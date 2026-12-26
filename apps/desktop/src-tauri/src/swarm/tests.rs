//! The adapter over real git and real sessions; only the model is scripted.

use super::launch::{classify, permission};
use super::{Desktop, DesktopSwarm, problems};
use crate::session_tools_test_support::{Fixture, block_on, git_output, init_repository};
use crate::state::HostState;
use crate::workspace_api::{
    WorkspaceCommand, WorkspaceEvent, WorkspaceEventPayload, WorkspaceEventPublisher,
    WorkspaceResult, dispatch_workspace_command,
};
use piui_index::TrustState;
use piui_runtime::workspace_runtime::{
    HarnessKind, NativeRuntime, NativeRuntimeConfig, PermissionMode,
};
use piui_swarm::host::{Launch, Outcome, RunRef, Signals, SwarmHost};
use piui_swarm::model::{
    Access, Agent, AttemptOutcome, Command, Level, ProblemCode, Recipe, Reply, Row, RunStatus,
    RunView, TaskStatus,
};
use piui_swarm::{Journal, SwarmError, SwarmErrorCode, SwarmService};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::watch;

/// The prompt scripts the agent: `write:<path>=<text>` edits its folder,
/// `ask` requests an approval, `limit-once` reports a usage limit the first
/// time any agent meets it, `sign-in` a missing sign-in, `hold` never ends,
/// `heavy` runs the command of `PIUI_SWARM_LOAD`, in the queue when told of one.
const AGENT: &str = r#"
    const fs = await import('node:fs');
    const path = await import('node:path');
    let status = 'idle', pending;
    const blocks = [];
    const native = {supported:true,enforcement:'native'};
    const unsupported = {supported:false,enforcement:'unsupported'};
    const setStatus = (next) => { status = next; emit({type:'status',status:next}); };
    const say = (text) => {
      const block = {id:`b${blocks.length}`,kind:'assistant',label:'Assistant',status:'complete',text};
      blocks.push(block); emit({type:'block',block});
    };
    const end = (outcome) => { emit({type:'turnCompleted',outcome}); setStatus('idle'); };
    const fail = (message) => { emit({type:'error',message}); end('failed'); };
    return {
      snapshot() {
        return {nativeId:path.basename(config.sessionDir),materialized:false,title:config.title ?? 'Agent',status,blocks,approvals:pending ? [pending] : [],
          capabilities:{prompt:native,resume:native,models:native,approvals:native,instructions:unsupported,toolPolicy:native,nativeSubagents:unsupported},models:[]};
      },
      async prompt({ text }) {
        const task = /<task>([^]*?)<\/task>/.exec(text)?.[1] ?? text;
        setStatus('running');
        if (task.includes('sign-in')) { fail('Codex authentication is unavailable.'); return {accepted:true}; }
        if (task.includes('limit-once')) {
          const mark = path.join(config.sessionDir, '..', 'limited');
          if (!fs.existsSync(mark)) { fs.writeFileSync(mark, ''); fail('A Codex usage limit prevents this turn.'); return {accepted:true}; }
        }
        if (task.includes('hold')) { say('Working'); return {accepted:true}; }
        for (const [, file, value] of task.matchAll(/write:(\S+)=(\S+)/g)) {
          fs.mkdirSync(path.dirname(path.join(config.cwd, file)), {recursive:true});
          fs.writeFileSync(path.join(config.cwd, file), value + '\n');
        }
        if (task.includes('heavy')) {
          say('Working');
          const { spawn } = await import('node:child_process');
          const queue = process.env.PIUI_SWARM_DIRECT ? undefined : /node "([^"]+)"/.exec(text)?.[1];
          const command = process.env.PIUI_SWARM_LOAD;
          const child = queue
            ? spawn(process.execPath, [queue, command], {stdio:'ignore',windowsHide:true})
            : spawn(command, {shell:true,stdio:'ignore',windowsHide:true});
          child.on('close', (code) => { say(`Heavy ${code}`); end('succeeded'); });
          return {accepted:true};
        }
        if (task.includes('ask')) {
          pending = {id:'ask-1',kind:'command',title:'Run',description:'echo',decisions:['approve-once','deny']};
          emit({type:'approval',approval:pending});
          return {accepted:true};
        }
        say(`Report from ${config.harness} ${config.permissionMode}`); end('succeeded');
        return {accepted:true};
      },
      respond({ decision }) { pending = undefined; say(`Decision ${decision}`); end('succeeded'); return null; },
      interrupt() { if (status === 'running') end('interrupted'); return null; },
      dispose() { return null; },
    };
"#;

struct Test {
    fixture: Fixture,
    seen: Mutex<Vec<WorkspaceEvent>>,
}

type Shared = Arc<Test>;

impl Desktop for Shared {
    fn host(&self) -> &HostState {
        &self.fixture.state
    }

    fn publisher(&self) -> WorkspaceEventPublisher {
        let test = Arc::clone(self);
        Arc::new(move |event| test.seen.lock().expect("events").push(event))
    }
}

impl Test {
    fn new(label: &str) -> (Shared, Arc<Mutex<Vec<NativeRuntimeConfig>>>) {
        let test = Arc::new(Self {
            fixture: Fixture::new(label, false),
            seen: Mutex::default(),
        });
        let starts = Arc::new(Mutex::new(Vec::new()));
        let captured = Arc::clone(&starts);
        test.fixture
            .state
            .workspace
            .replace_native_spawner(move |config: NativeRuntimeConfig| {
                captured.lock().expect("starts").push(config.clone());
                NativeRuntime::spawn_test_adapter(config, AGENT)
            });
        (test, starts)
    }

    fn repository(&self) -> (String, PathBuf) {
        let path = self.fixture.root.join("project");
        init_repository(&path);
        (self.fixture.project(&path, TrustState::Trusted), path)
    }
}

fn agent(harness: &str) -> Agent {
    Agent {
        harness: harness.into(),
        model: None,
        thinking_level: None,
        service_tier: None,
    }
}

fn recipe(rows: &[(&str, u32)], access: Access) -> Recipe {
    let row = |(index, (harness, share)): (usize, &(&str, u32))| Row {
        id: format!("r{index}"),
        share: *share,
        agent: agent(harness),
    };
    Recipe {
        lead: None,
        work: rows.iter().enumerate().map(row).collect(),
        strong: Vec::new(),
        check: Vec::new(),
        access,
        concurrent: 4,
        max_tasks: 50,
        attempts: 2,
        on_limit: piui_swarm::model::OnLimit::Others,
        check_command: None,
    }
}

/// Installed harnesses differ between computers; the runs below do not ask.
struct Anywhere(DesktopSwarm<Shared>);

macro_rules! forward {
    ($(fn $name:ident(&self $(, $arg:ident: $kind:ty)*) -> $out:ty;)*) => {
        $(fn $name(&self $(, $arg: $kind)*) -> $out { self.0.$name($($arg),*) })*
    };
}

impl SwarmHost for Anywhere {
    fn problems(
        &self,
        _: String,
        _: Recipe,
    ) -> piui_swarm::host::HostFuture<Result<Vec<piui_swarm::model::Problem>, SwarmError>> {
        Box::pin(async { Ok(Vec::new()) })
    }

    forward! {
        fn open(&self, run: RunRef, access: Access) -> piui_swarm::host::HostFuture<Result<piui_swarm::host::Base, SwarmError>>;
        fn run(&self, launch: Launch, signals: Signals) -> piui_swarm::host::HostFuture<Outcome>;
        fn collect(&self, run: RunRef, attempt: String, base: String, title: String) -> piui_swarm::host::HostFuture<Result<piui_swarm::host::Collected, SwarmError>>;
        fn merge(&self, run: RunRef, job: piui_swarm::host::MergeJob) -> piui_swarm::host::HostFuture<Result<piui_swarm::host::Merge, SwarmError>>;
        fn advance(&self, run: RunRef, old: String, new: String) -> piui_swarm::host::HostFuture<Result<(), SwarmError>>;
        fn tip(&self, run: RunRef) -> piui_swarm::host::HostFuture<Result<String, SwarmError>>;
        fn release(&self, run: RunRef, attempt: String) -> piui_swarm::host::HostFuture<()>;
        fn apply(&self, run: RunRef, base: String, tip: String) -> piui_swarm::host::HostFuture<Result<(), SwarmError>>;
        fn forget(&self, run: RunRef, sessions: Vec<String>, discard: Option<String>) -> piui_swarm::host::HostFuture<()>;
        fn queue(&self) -> Option<String>;
        fn free_memory(&self) -> Option<u64>;
        fn weight(&self, agent: &Agent) -> u64;
    }
}

fn service(test: &Shared) -> SwarmService {
    let journal = Journal::open(&test.fixture.root.join("swarm.sqlite")).expect("journal");
    SwarmService::open(Arc::new(Anywhere(DesktopSwarm(Arc::clone(test)))), journal)
        .expect("service")
}

async fn ask(service: &SwarmService, command: Command) -> RunView {
    match service.handle(command).await.expect("answers") {
        Reply::Run { run } => *run,
        other => panic!("unexpected {other:?}"),
    }
}

async fn finish(
    service: &SwarmService,
    workspace: &str,
    recipe: Recipe,
    items: &[&str],
) -> RunView {
    let started = ask(
        service,
        Command::Start {
            workspace_id: workspace.into(),
            recipe,
            goal: "Change the project".into(),
            items: Some(items.iter().map(|item| (*item).to_owned()).collect()),
            title: None,
        },
    )
    .await;
    settle(service, &started.summary.id).await
}

async fn settle(service: &SwarmService, run_id: &str) -> RunView {
    for _ in 0..600 {
        let run = ask(
            service,
            Command::Run {
                run_id: run_id.into(),
            },
        )
        .await;
        if !matches!(
            run.summary.status,
            RunStatus::Planning | RunStatus::Working | RunStatus::Summing
        ) {
            return run;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("the run did not settle");
}

fn copies(test: &Test) -> Vec<PathBuf> {
    let root = test.fixture.root.join("data/worktrees/swarm");
    let runs = std::fs::read_dir(root).into_iter().flatten().flatten();
    runs.flat_map(|run| {
        std::fs::read_dir(run.path())
            .into_iter()
            .flatten()
            .flatten()
    })
    .map(|entry| entry.path())
    .filter(|path| path.join(".git").exists())
    .collect()
}

#[test]
fn agents_of_several_harnesses_edit_copies_and_the_result_is_applied_once() {
    let (test, starts) = Test::new("swarm-edit");
    let (workspace, project) = test.repository();
    std::fs::write(project.join("draft.txt"), "mine\n").expect("draft");
    block_on(async {
        let service = service(&test);
        let run = finish(
            &service,
            &workspace,
            recipe(&[("codex", 2), ("claude-code", 1), ("pi", 1)], Access::Full),
            &[
                "write:one.txt=1",
                "write:two.txt=2",
                "write:three/deep.txt=3",
                "limit-once write:four.txt=4",
                "write:src/f.txt=5",
                "read only",
            ],
        )
        .await;
        assert_eq!(run.summary.status, RunStatus::Done, "{run:#?}");
        assert!(run.tasks.iter().all(|task| task.status == TaskStatus::Done));
        assert_eq!(run.changes.as_ref().map(|changes| changes.files), Some(5));
        assert!(
            !project.join("one.txt").exists(),
            "nothing before the person asks"
        );

        {
            let starts = starts.lock().expect("starts");
            let harnesses: HashSet<_> = starts
                .iter()
                .map(|start| start.harness.to_string())
                .collect();
            assert_eq!(harnesses.len(), 3);
            let folders: HashSet<_> = starts.iter().map(|start| start.cwd.clone()).collect();
            assert_eq!(
                folders.len(),
                starts.len(),
                "every attempt has its own copy"
            );
            assert!(starts.iter().all(|start| {
                start.swarm
                    && start.background_tasks == Some(false)
                    && start.plugin_mcp_servers.is_empty()
                    && start.host_tools.is_empty()
                    && start.permission_mode == PermissionMode::FullAccess
            }));
        }
        assert!(copies(&test).is_empty(), "finished copies are removed");
        assert!(
            test.seen.lock().expect("events").is_empty(),
            "nobody watched"
        );

        let applied = ask(
            &service,
            Command::Apply {
                run_id: run.summary.id.clone(),
            },
        )
        .await;
        assert!(applied.changes.is_some_and(|changes| changes.applied));
        assert_eq!(
            std::fs::read_to_string(project.join("three/deep.txt")).expect("file"),
            "3\n"
        );
        assert_eq!(
            std::fs::read_to_string(project.join("draft.txt")).expect("draft"),
            "mine\n"
        );
        assert_eq!(git_output(&project, &["branch", "--show-current"]), "main");

        service
            .handle(Command::DeleteRun {
                run_id: run.summary.id,
            })
            .await
            .expect("deletes");
        assert_eq!(git_output(&project, &["branch", "--list", "nano/*"]), "");
        assert_eq!(
            git_output(&project, &["worktree", "list"]).lines().count(),
            1
        );
    });
}

#[test]
fn two_agents_on_one_line_are_merged_in_turn_and_a_changed_project_is_left_alone() {
    let (test, _) = Test::new("swarm-conflict");
    let (workspace, project) = test.repository();
    block_on(async {
        let service = service(&test);
        let run = finish(
            &service,
            &workspace,
            recipe(&[("codex", 1)], Access::Full),
            &["write:gone.txt=left", "write:gone.txt=right"],
        )
        .await;
        assert_eq!(run.summary.status, RunStatus::Done, "{run:#?}");
        assert!(run.tasks.iter().any(|task| task.attempts == 2));
        std::fs::write(project.join("gone.txt"), "the person's\n").expect("edits");
        let refused = service
            .handle(Command::Apply {
                run_id: run.summary.id.clone(),
            })
            .await
            .expect_err("does not apply");
        assert_eq!(refused.code, SwarmErrorCode::ApplyConflict);
        assert_eq!(
            std::fs::read_to_string(project.join("gone.txt")).expect("file"),
            "the person's\n"
        );
        service
            .handle(Command::DeleteRun {
                run_id: run.summary.id,
            })
            .await
            .expect("deletes");
        // Work nobody took stays on its branch.
        assert_ne!(git_output(&project, &["branch", "--list", "nano/*"]), "");
    });
}

#[test]
fn a_signed_out_harness_leaves_its_part_to_the_others() {
    let (test, starts) = Test::new("swarm-sign-in");
    let (workspace, _) = test.repository();
    block_on(async {
        let service = service(&test);
        let run = finish(
            &service,
            &workspace,
            recipe(&[("codex", 1)], Access::Read),
            &["sign-in"],
        )
        .await;
        assert_eq!(run.summary.status, RunStatus::Paused, "{run:#?}");
        assert!(run.rows.iter().any(|row| row.blocked.is_some()));
        let starts = starts.lock().expect("starts");
        assert_eq!(starts[0].permission_mode, PermissionMode::ReadOnly);
        assert!(copies(&test).is_empty(), "reading needs no copy");
    });
}

#[test]
fn a_chat_streams_only_while_it_is_read_and_stopping_ends_its_process() {
    let (test, _) = Test::new("swarm-view");
    let (workspace, _) = test.repository();
    block_on(async {
        let service = service(&test);
        let run = ask(
            &service,
            Command::Start {
                workspace_id: workspace.clone(),
                recipe: recipe(&[("codex", 1)], Access::Read),
                goal: "Look".into(),
                items: Some(vec!["hold".into()]),
                title: None,
            },
        )
        .await;
        let run_id = run.summary.id;
        let session_id = loop {
            let run = ask(
                &service,
                Command::Run {
                    run_id: run_id.clone(),
                },
            )
            .await;
            if let Some(id) = run.tasks[0].session_id.clone()
                && test
                    .fixture
                    .state
                    .workspace
                    .subscribe_turns(&id)
                    .is_ok_and(|turns| turns.is_some())
            {
                break id;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        };
        let listed = async || {
            let answer = dispatch_workspace_command(
                &test.fixture.state,
                WorkspaceCommand::Catalog {},
                Arc::new(|_| {}),
            )
            .await
            .expect("catalog");
            let WorkspaceResult::Catalog { catalog } = answer else {
                panic!("a catalog");
            };
            catalog.sessions
        };
        assert!(listed().await.is_empty(), "nobody opened the agent's chat");
        dispatch_workspace_command(
            &test.fixture.state,
            WorkspaceCommand::Snapshot {
                session_id: session_id.clone(),
            },
            Arc::new(|_| {}),
        )
        .await
        .expect("opens the chat");
        let shown = listed().await;
        assert_eq!(shown.len(), 1);
        assert_eq!(shown[0].run_id, Some(format!("swarm-{run_id}")));
        ask(
            &service,
            Command::Stop {
                run_id: run_id.clone(),
            },
        )
        .await;
        let run = settle(&service, &run_id).await;
        assert_eq!(run.summary.status, RunStatus::Stopped);
        for _ in 0..100 {
            if test
                .fixture
                .state
                .workspace
                .subscribe_turns(&session_id)
                .is_ok_and(|t| t.is_none())
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let seen = test.seen.lock().expect("events");
        assert!(matches!(
            seen.last().map(|event| &event.event),
            Some(WorkspaceEventPayload::Session { .. })
        ));
        assert!(seen.iter().all(|event| event.session_id == session_id));
    });
}

async fn single(
    test: &Shared,
    workspace: &str,
    harness: &str,
    ceiling: Access,
    task: &str,
) -> Outcome {
    let (_stop, stopped) = watch::channel(false);
    DesktopSwarm(Arc::clone(test))
        .run(
            Launch {
                run: RunRef {
                    id: uuid::Uuid::new_v4().to_string(),
                    workspace_id: workspace.into(),
                },
                attempt_id: "a1".into(),
                session_id: uuid::Uuid::new_v4().to_string(),
                title: "One".into(),
                level: Level::Work,
                agent: agent(harness),
                access: ceiling,
                ceiling,
                prompt: task.into(),
                copy: None,
                diff_from: None,
            },
            Signals {
                stop: stopped,
                answered: Box::new(|| {}),
                activity: Box::new(|_| {}),
            },
        )
        .await
}

#[test]
fn requests_are_granted_only_with_full_access() {
    let (test, _) = Test::new("swarm-approvals");
    let (workspace, _) = test.repository();
    block_on(async {
        let asked = |harness, ceiling| single(&test, &workspace, harness, ceiling, "ask");
        assert_eq!(
            asked("codex", Access::Full).await,
            Outcome::Answer("Decision approve-once".into())
        );
        assert_eq!(
            asked("codex", Access::Read).await,
            Outcome::Answer("Decision deny".into())
        );
        assert!(matches!(
            asked("hermes", Access::Read).await,
            Outcome::Unavailable(_)
        ));
        test.fixture.set_trust(&workspace, TrustState::Restricted);
        assert!(matches!(
            asked("codex", Access::Full).await,
            Outcome::Unavailable(_)
        ));
    });
}

#[test]
fn a_project_without_git_is_edited_in_place_by_one_agent_at_a_time() {
    let (test, starts) = Test::new("swarm-plain");
    let folder = test.fixture.root.join("plain");
    if !crate::session_tools_test_support::outside_any_repository(&test.fixture.root) {
        return;
    }
    let workspace = test.fixture.project(&folder, TrustState::Trusted);
    block_on(async {
        let service = service(&test);
        let run = finish(
            &service,
            &workspace,
            recipe(&[("claude-code", 1)], Access::Write),
            &["write:a.txt=1", "write:b.txt=2"],
        )
        .await;
        assert_eq!(run.summary.status, RunStatus::Done, "{run:#?}");
        assert!(run.changes.is_none());
        assert!(folder.join("a.txt").is_file() && folder.join("b.txt").is_file());
        let starts = starts.lock().expect("starts");
        // Claude Code gets an enforced tool list without a shell.
        assert!(starts.iter().all(|start| {
            start.allowed_tools.as_ref().is_some_and(|tools| {
                tools.contains(&"Edit".to_owned()) && !tools.contains(&"Bash".to_owned())
            })
        }));
    });
}

#[test]
fn a_nested_project_works_in_the_same_folder_of_its_copy() {
    let (test, starts) = Test::new("swarm-nested");
    let (_, project) = test.repository();
    let nested = project.join("src");
    let workspace = test.fixture.project(&nested, TrustState::Trusted);
    block_on(async {
        let service = service(&test);
        let run = finish(
            &service,
            &workspace,
            Recipe {
                check: vec![Row {
                    id: "c".into(),
                    share: 1,
                    agent: agent("claude-code"),
                }],
                check_command: Some("git rev-parse --show-prefix".into()),
                ..recipe(&[("codex", 1)], Access::Full)
            },
            &["write:new.txt=1"],
        )
        .await;
        assert_eq!(run.summary.status, RunStatus::Done, "{run:#?}");
        assert!(
            starts
                .lock()
                .expect("starts")
                .iter()
                .all(|start| start.cwd.ends_with("src"))
        );
        ask(
            &service,
            Command::Apply {
                run_id: run.summary.id.clone(),
            },
        )
        .await;
        assert!(nested.join("new.txt").is_file());
        let Reply::Task { detail } = service
            .handle(Command::Task {
                run_id: run.summary.id,
                task_id: run.tasks[0].id.clone(),
            })
            .await
            .expect("task")
        else {
            panic!("no task")
        };
        assert!(
            detail
                .attempts
                .iter()
                .all(|attempt| attempt.outcome == AttemptOutcome::Answer)
        );
    });
}

#[test]
fn failures_are_told_apart_by_the_fixed_sentences_of_the_bridges() {
    let limit =
        "Your Claude subscription usage limit was reached. It resets at 2099-01-01T00:00:00.000Z.";
    let Outcome::Limited(Some(wait)) =
        classify("Claude Code could not complete this turn.", Some(limit))
    else {
        panic!("a limit")
    };
    assert!(wait > Duration::from_secs(3600));
    for text in [
        "A Codex usage limit prevents this turn.",
        "The Codex model provider is unavailable.",
        "Nano is receiving too many requests. Try again shortly.",
        "The Pi model provider is temporarily unavailable.",
        "Your Nano credits are used up.",
    ] {
        assert_eq!(classify(text, None), Outcome::Limited(None), "{text}");
    }
    for text in [
        "Codex authentication is unavailable.",
        "Claude Code could not authenticate. Sign in to Claude Code with your Claude subscription again.",
        "The Pi runtime could not authenticate the selected model.",
        "Sign in to Nano to continue.",
        "Sign in to OpenCode again, then retry this message.",
    ] {
        assert_eq!(classify(text, None), Outcome::SignIn, "{text}");
    }
    assert!(matches!(
        classify("The selected Pi model is unavailable.", None),
        Outcome::Unavailable(_)
    ));
    assert!(matches!(
        classify("Codex rejected the model request.", None),
        Outcome::Failed(_)
    ));
}

#[test]
fn a_recipe_names_what_this_computer_cannot_run() {
    let ready: HashSet<String> = ["codex", "pi", "hermes"].map(str::to_owned).into();
    let found = |rows: &[(&str, u32)], access, sandbox| {
        problems(&recipe(rows, access), &ready, sandbox)
            .into_iter()
            .map(|problem| (problem.row_id.unwrap_or_default(), problem.code))
            .collect::<Vec<_>>()
    };
    assert!(found(&[("codex", 1), ("pi", 1)], Access::Read, false).is_empty());
    assert!(
        found(
            &[("codex", 1), ("pi", 1), ("hermes", 1)],
            Access::Full,
            false
        )
        .is_empty()
    );
    assert_eq!(
        found(
            &[("codex", 1), ("pi", 1), ("claude-code", 1), ("no such", 1)],
            Access::Write,
            false
        ),
        [
            ("r0".to_owned(), ProblemCode::CodexSandboxUnverified),
            ("r1".to_owned(), ProblemCode::NeedsFullAccess),
            ("r2".to_owned(), ProblemCode::HarnessUnavailable),
            ("r3".to_owned(), ProblemCode::HarnessUnavailable),
        ]
    );
    assert_eq!(
        found(&[("hermes", 1)], Access::Read, true),
        [("r0".to_owned(), ProblemCode::NeedsFullAccess)]
    );
    assert_eq!(
        permission(HarnessKind::Nano, Access::Write, Access::Write),
        None
    );
}

#[test]
fn the_history_of_a_finished_agent_stays_readable_after_its_copy_is_gone() {
    let (test, starts) = Test::new("swarm-history");
    let (workspace, _) = test.repository();
    block_on(async {
        let service = service(&test);
        let run = finish(
            &service,
            &workspace,
            recipe(&[("codex", 1)], Access::Full),
            &["write:one.txt=1"],
        )
        .await;
        let session = run.tasks[0].session_id.clone().expect("session");
        let cwd = starts.lock().expect("starts")[0].cwd.clone();
        let kept = test
            .fixture
            .state
            .workspace
            .session_cwd(&session, Path::new("elsewhere"));
        assert_eq!(kept.as_deref(), Some(cwd.as_path()));
        assert_eq!(std::fs::read_dir(&cwd).expect("empty folder").count(), 0);
    });
}

/// The load of a whole swarm on this computer, for a sampler beside it
/// (ADR-113): `PIUI_SWARM_AGENTS` agents, each with one heavy command.
#[test]
#[ignore = "loads the computer; run by hand"]
fn load_of_many_agents() {
    let count: u32 = std::env::var("PIUI_SWARM_AGENTS")
        .expect("PIUI_SWARM_AGENTS")
        .parse()
        .expect("a number");
    let (test, _) = Test::new("swarm-load");
    let (workspace, _) = test.repository();
    block_on(async {
        let service = service(&test);
        let started = ask(
            &service,
            Command::Start {
                workspace_id: workspace,
                recipe: Recipe {
                    concurrent: count,
                    ..recipe(&[("claude-code", 100)], Access::Full)
                },
                goal: "Change the project".into(),
                items: Some(
                    (0..count)
                        .map(|index| format!("heavy write:f{index}.txt=x"))
                        .collect(),
                ),
                title: None,
            },
        )
        .await;
        let mut peak = 0;
        loop {
            let run = ask(
                &service,
                Command::Run {
                    run_id: started.summary.id.clone(),
                },
            )
            .await;
            let working = run
                .tasks
                .iter()
                .filter(|task| task.status == TaskStatus::Running)
                .count();
            peak = peak.max(working);
            if !matches!(run.summary.status, RunStatus::Working | RunStatus::Planning) {
                println!(
                    "done={} peak={peak} {:?}",
                    run.summary.done, run.summary.status
                );
                for task in run.tasks.iter().filter(|task| task.note.is_some()) {
                    println!("{}: {:?} {:?}", task.title, task.status, task.note);
                }
                return;
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
    });
}
