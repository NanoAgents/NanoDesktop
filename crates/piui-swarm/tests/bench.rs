//! A hundred agents against a hostile world: provider limits, lost sessions,
//! merge conflicts, bad reviews and a process that dies at any moment.
//! Time is virtual, the journal is a real file.

use piui_swarm::host::{
    Base, Collected, HostFuture, Launch, Merge, MergeJob, Outcome, RunRef, Signals, SwarmHost,
};
use piui_swarm::model::{
    Access, Activity, ActivityKind, Agent, Block, Command, Entry, EntryKind, EntryStatus, Level,
    OnLimit, PauseReason, Problem, Recipe, Reply, Role, Row, RunStatus, RunView, SwarmError,
    SwarmErrorCode, TaskStatus,
};
use piui_swarm::{Journal, SwarmService};
use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::time::{Instant, sleep};

type Files = BTreeMap<String, String>;

#[derive(Default)]
struct World {
    seed: u64,
    /// Agents one harness carries at once; more are refused.
    capacity: HashMap<String, u32>,
    running: HashMap<String, u32>,
    peak: u32,
    launches: HashMap<String, u32>,
    limited: u32,
    signed_out: Vec<String>,
    /// Percent of attempts that go wrong.
    chaos: u64,
    lead: Vec<String>,
    commits: HashMap<String, Files>,
    parents: HashMap<String, String>,
    copies: HashMap<String, String>,
    branch: Option<String>,
    /// Successful moves of the branch.
    moves: u32,
    prompts: Vec<(Level, String)>,
    applied: Option<(String, String)>,
    /// How the next attempts end after the agent has begun to work.
    ends: Vec<Outcome>,
    /// The person's own folder stands on the result branch.
    held: bool,
    /// Copies that cannot be read.
    locked: bool,
    /// Workers end their reports with a note.
    notes: bool,
    /// Reviews that reject.
    rejects: u32,
    /// Lead attempts that fail.
    lead_fails: u32,
}

impl World {
    fn dice(&mut self, below: u64) -> u64 {
        self.seed = self.seed.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.seed;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        (z ^ (z >> 31)) % below.max(1)
    }

    fn unlucky(&mut self) -> bool {
        self.dice(100) < self.chaos
    }

    fn commit(&mut self, files: Files, parent: &str) -> String {
        let id = format!("c{}", self.commits.len());
        self.commits.insert(id.clone(), files);
        self.parents.insert(id.clone(), parent.to_owned());
        id
    }
}

#[derive(Clone, Default)]
struct Fake(Arc<Mutex<World>>);

/// Counts an agent as running for as long as its future lives.
struct Seat(Fake, String);

impl Drop for Seat {
    fn drop(&mut self) {
        let mut world = self.0.0.lock().unwrap();
        *world.running.get_mut(&self.1).unwrap() -= 1;
    }
}

fn running_tests() -> Activity {
    Activity {
        kind: ActivityKind::Tool,
        tool_name: Some("bash".into()),
        label: Some("Command".into()),
        title: Some("pnpm test".into()),
    }
}

const IO: SwarmError = SwarmError::new(SwarmErrorCode::IoError);

impl SwarmHost for Fake {
    fn problems(&self, _: String, _: Recipe) -> HostFuture<Result<Vec<Problem>, SwarmError>> {
        Box::pin(async { Ok(Vec::new()) })
    }

    fn open(&self, run: RunRef, access: Access) -> HostFuture<Result<Base, SwarmError>> {
        let fake = self.clone();
        Box::pin(async move {
            sleep(Duration::from_millis(50)).await;
            let mut world = fake.0.lock().unwrap();
            Ok(match access {
                Access::Read => Base::None,
                Access::Full => Base::Folder,
                Access::Write => {
                    let commit = world.commit(Files::new(), "");
                    world.branch = Some(commit.clone());
                    Base::Copies {
                        branch: format!("nano/swarm-{}", run.id),
                        commit,
                    }
                }
            })
        })
    }

    fn run(&self, launch: Launch, mut signals: Signals) -> HostFuture<Outcome> {
        let fake = self.clone();
        Box::pin(async move {
            let harness = launch.agent.harness.clone();
            let (seat, over, unlucky, kind, first, rest) = {
                let mut world = fake.0.lock().unwrap();
                *world.running.entry(harness.clone()).or_default() += 1;
                let seat = Seat(fake.clone(), harness.clone());
                if world.signed_out.contains(&harness) {
                    drop(world);
                    return Outcome::SignIn;
                }
                *world.launches.entry(harness.clone()).or_default() += 1;
                world.prompts.push((launch.level, launch.prompt.clone()));
                let all: u32 = world.running.values().sum();
                world.peak = world.peak.max(all);
                let over = world
                    .capacity
                    .get(&harness)
                    .is_some_and(|most| world.running[&harness] > *most);
                if let Some(commit) = &launch.copy {
                    world
                        .copies
                        .insert(launch.attempt_id.clone(), commit.clone());
                }
                (
                    seat,
                    over,
                    world.unlucky(),
                    world.dice(4),
                    500 + world.dice(3000),
                    5000 + world.dice(60_000),
                )
            };
            sleep(Duration::from_millis(first)).await;
            if over {
                fake.0.lock().unwrap().limited += 1;
                return Outcome::Limited(None);
            }
            (signals.answered)();
            for _ in 0..2 {
                (signals.activity)(running_tests());
            }
            tokio::select! {
                () = sleep(Duration::from_millis(rest)) => {}
                _ = signals.stop.wait_for(|stop| *stop) => return Outcome::Stopped,
            }
            drop(seat);
            let mut world = fake.0.lock().unwrap();
            if launch.level == Level::Lead && world.lead_fails > 0 {
                world.lead_fails -= 1;
                return Outcome::Failed("lost".into());
            }
            if !world.ends.is_empty() {
                return world.ends.remove(0);
            }
            if unlucky && launch.level != Level::Lead {
                return match kind {
                    0 => Outcome::Failed("tool crashed".into()),
                    1 => Outcome::Unknown,
                    2 => Outcome::Answer("BLOCKED: nothing found".into()),
                    _ if launch.level == Level::Check => {
                        Outcome::Answer(r#"{"pass":false,"reason":"no evidence"}"#.into())
                    }
                    _ => Outcome::Unavailable("spawn failed".into()),
                };
            }
            match launch.level {
                Level::Lead => Outcome::Answer(if world.lead.is_empty() {
                    "# Result".into()
                } else {
                    world.lead.remove(0)
                }),
                Level::Check if world.rejects > 0 => {
                    world.rejects -= 1;
                    Outcome::Answer(r#"{"pass":false,"reason":"No test."}"#.into())
                }
                Level::Check => Outcome::Answer(r#"Checked. {"pass":true}"#.into()),
                Level::Work | Level::Strong if world.notes => {
                    Outcome::Answer(format!("Report on {0}\nNOTE: {0} uses tabs", launch.title))
                }
                Level::Work | Level::Strong => {
                    Outcome::Answer(format!("Report on {}", launch.title))
                }
            }
        })
    }

    fn collect(
        &self,
        _: RunRef,
        attempt_id: String,
        _: String,
        title: String,
    ) -> HostFuture<Result<Collected, SwarmError>> {
        let fake = self.clone();
        Box::pin(async move {
            sleep(Duration::from_millis(40)).await;
            let mut world = fake.0.lock().unwrap();
            if world.locked {
                return Err(IO);
            }
            let base = world.copies.get(&attempt_id).cloned().ok_or(IO)?;
            let mut files = world.commits[&base].clone();
            files.insert(title.clone(), attempt_id.clone());
            // Some tasks touch one shared file, so they conflict.
            if world.dice(10) == 0 && world.chaos > 0 {
                files.insert("shared".into(), attempt_id);
            }
            let commit = world.commit(files, &base);
            Ok(Collected {
                commit: Some(commit),
                files: 1,
            })
        })
    }

    fn merge(&self, _: RunRef, job: MergeJob) -> HostFuture<Result<Merge, SwarmError>> {
        let fake = self.clone();
        Box::pin(async move {
            sleep(Duration::from_millis(30)).await;
            let mut world = fake.0.lock().unwrap();
            let MergeJob { tip, commit, .. } = job;
            let base = world.commits[&world.parents[&commit]].clone();
            let theirs = world.commits[&commit].clone();
            let mut merged = world.commits[&tip].clone();
            for (path, text) in &theirs {
                if base.get(path) == Some(text) {
                    continue;
                }
                if merged.get(path) != base.get(path) {
                    return Ok(Merge::Conflict(vec![path.clone()]));
                }
                merged.insert(path.clone(), text.clone());
            }
            let files = u32::try_from(merged.len()).unwrap();
            let commit = world.commit(merged, &tip);
            Ok(Merge::Ready { commit, files })
        })
    }

    fn advance(&self, _: RunRef, old: String, new: String) -> HostFuture<Result<(), SwarmError>> {
        let fake = self.clone();
        Box::pin(async move {
            sleep(Duration::from_millis(20)).await;
            {
                let mut world = fake.0.lock().unwrap();
                if world.held {
                    return Err(SwarmError::new(SwarmErrorCode::Conflict));
                }
                if world.branch.as_ref() != Some(&old) {
                    return Err(IO);
                }
                world.branch = Some(new);
                world.moves += 1;
            }
            // Dying here leaves a moved branch the journal does not know about.
            sleep(Duration::from_millis(20)).await;
            Ok(())
        })
    }

    fn tip(&self, _: RunRef) -> HostFuture<Result<String, SwarmError>> {
        let fake = self.clone();
        Box::pin(async move { fake.0.lock().unwrap().branch.clone().ok_or(IO) })
    }

    fn release(&self, _: RunRef, attempt_id: String) -> HostFuture<()> {
        let fake = self.clone();
        Box::pin(async move {
            fake.0.lock().unwrap().copies.remove(&attempt_id);
        })
    }

    fn apply(&self, _: RunRef, base: String, tip: String) -> HostFuture<Result<(), SwarmError>> {
        let fake = self.clone();
        Box::pin(async move {
            fake.0.lock().unwrap().applied = Some((base, tip));
            Ok(())
        })
    }

    fn forget(&self, _: RunRef, _: Vec<String>, _: Option<String>) -> HostFuture<()> {
        Box::pin(async {})
    }

    fn free_memory(&self) -> Option<u64> {
        None
    }

    fn weight(&self, _: &Agent) -> u64 {
        100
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

fn rows(level: &str, rows: &[(&str, u32)]) -> Vec<Row> {
    rows.iter()
        .map(|(harness, share)| Row {
            id: format!("{level}-{harness}"),
            share: *share,
            agent: agent(harness),
        })
        .collect()
}

fn recipe(work: &[(&str, u32)], access: Access) -> Recipe {
    Recipe {
        lead: None,
        work: rows("work", work),
        strong: Vec::new(),
        check: Vec::new(),
        access,
        concurrent: 100,
        max_tasks: 500,
        attempts: 5,
        on_limit: OnLimit::Others,
        check_command: None,
    }
}

fn start(recipe: Recipe, tasks: usize) -> Command {
    Command::Start {
        workspace_id: "w".into(),
        recipe,
        goal: "Audit every module".into(),
        items: (tasks > 0).then(|| (1..=tasks).map(|n| format!("module {n}")).collect()),
        title: None,
    }
}

fn run_of(reply: Reply) -> RunView {
    match reply {
        Reply::Run { run } => *run,
        other => panic!("{other:?}"),
    }
}

async fn get(service: &SwarmService, run_id: &str) -> RunView {
    run_of(
        service
            .handle(Command::Run {
                run_id: run_id.into(),
            })
            .await
            .unwrap(),
    )
}

/// Waits until the run rests: paused, done, failed or stopped.
async fn rest(service: &SwarmService, run_id: &str) -> RunView {
    let deadline = Instant::now() + Duration::from_secs(3600);
    loop {
        let run = get(service, run_id).await;
        let moving = matches!(
            run.summary.status,
            RunStatus::Planning | RunStatus::Working | RunStatus::Summing
        );
        if !moving && run.running == 0 {
            return run;
        }
        assert!(
            Instant::now() < deadline,
            "stuck: {:?} {:?}",
            run.summary,
            run.rows
        );
        sleep(Duration::from_secs(1)).await;
    }
}

fn open(fake: &Fake, path: &Path) -> SwarmService {
    SwarmService::open(Arc::new(fake.clone()), Journal::open(path).unwrap()).unwrap()
}

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .start_paused(true)
        .build()
        .unwrap()
}

fn all_done(run: &RunView) {
    let open: Vec<_> = run
        .tasks
        .iter()
        .filter(|task| task.status != TaskStatus::Done)
        .collect();
    assert!(open.is_empty(), "{open:?}");
    assert_eq!(run.summary.status, RunStatus::Done);
}

#[test]
fn a_hundred_agents_keep_their_shares() {
    let dir = tempfile::tempdir().unwrap();
    let fake = Fake::default();
    runtime().block_on(async {
        let service = open(&fake, &dir.path().join("s.sqlite"));
        let many = [
            ("claude-code", 50),
            ("codex", 30),
            ("pi", 12),
            ("nano", 5),
            ("hermes", 3),
        ];
        let run = run_of(
            service
                .handle(start(recipe(&many, Access::Read), 500))
                .await
                .unwrap(),
        );
        let run = rest(&service, &run.summary.id).await;
        all_done(&run);
        for (fact, (_, share)) in run.rows.iter().zip(many) {
            let target = 5 * share;
            assert!(
                fact.started.abs_diff(target) <= 6,
                "{:?} wants {target}",
                run.rows
            );
        }
        let peak = fake.0.lock().unwrap().peak;
        assert!((80..=100).contains(&peak), "{peak}");
        assert!(!service.active());
    });
}

#[test]
fn one_harness_alone_fills_every_place() {
    let dir = tempfile::tempdir().unwrap();
    let fake = Fake::default();
    runtime().block_on(async {
        let service = open(&fake, &dir.path().join("s.sqlite"));
        // The cap is for the lead's plans, never for a person's own list.
        let recipe = Recipe {
            max_tasks: 1,
            ..recipe(&[("codex", 40)], Access::Read)
        };
        let run = run_of(service.handle(start(recipe, 500)).await.unwrap());
        assert_eq!(run.summary.total, 500);
        all_done(&rest(&service, &run.summary.id).await);
        assert_eq!(fake.0.lock().unwrap().peak, 100);
    });
}

#[test]
fn a_provider_limit_costs_no_task_and_few_launches() {
    for on_limit in [OnLimit::Others, OnLimit::Wait] {
        let dir = tempfile::tempdir().unwrap();
        let fake = Fake::default();
        fake.0.lock().unwrap().capacity =
            HashMap::from([("codex".into(), 12), ("claude-code".into(), 30)]);
        runtime().block_on(async {
            let service = open(&fake, &dir.path().join("s.sqlite"));
            let recipe = Recipe {
                on_limit,
                ..recipe(&[("codex", 50), ("claude-code", 50)], Access::Read)
            };
            let run = run_of(service.handle(start(recipe, 300)).await.unwrap());
            let run = rest(&service, &run.summary.id).await;
            all_done(&run);
            assert!(run.tasks.iter().all(|task| task.attempts == 1));
            let world = fake.0.lock().unwrap();
            println!(
                "{on_limit:?}: limited {}, launches {:?}",
                world.limited, world.launches
            );
            assert!(world.limited > 0 && world.limited < 60, "{}", world.limited);
            if on_limit == OnLimit::Wait {
                assert!(run.rows[0].started.abs_diff(150) <= 5, "{:?}", run.rows);
            }
        });
    }
}

#[test]
fn a_hostile_world_loses_and_doubles_nothing() {
    // `SWARM_SEEDS=40` for a long run.
    let seeds = std::env::var("SWARM_SEEDS")
        .ok()
        .and_then(|n| n.parse().ok())
        .unwrap_or(2_u64);
    let mut deaths = 0;
    for seed in 0..seeds {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.sqlite");
        let fake = Fake::default();
        {
            let mut world = fake.0.lock().unwrap();
            world.seed = seed;
            world.chaos = 15;
            world.capacity = HashMap::from([("codex".into(), 20), ("pi".into(), 5)]);
        }
        let recipe = Recipe {
            strong: rows("strong", &[("claude-code", 1)]),
            check: rows("check", &[("codex", 50), ("claude-code", 50)]),
            ..recipe(
                &[("claude-code", 40), ("codex", 40), ("pi", 20)],
                Access::Write,
            )
        };
        let mut run_id = None;
        let mut last = String::new();
        let done = (0..400).find_map(|round| {
            let life = {
                let mut world = fake.0.lock().unwrap();
                Duration::from_millis(world.dice(if round < 25 { 60_000 } else { 100_000_000 }))
            };
            // Dropping the runtime ends every task where it stands.
            runtime().block_on(async {
                let service = open(&fake, &path);
                let id = match &run_id {
                    None => {
                        let run = run_of(service.handle(start(recipe.clone(), 100)).await.unwrap());
                        run_id.insert(run.summary.id).clone()
                    }
                    Some(id) => {
                        let run = get(&service, id).await;
                        if run.summary.status == RunStatus::Paused {
                            assert!(matches!(
                                run.pause_reason,
                                Some(
                                    PauseReason::Restart
                                        | PauseReason::NoRows
                                        | PauseReason::Launches
                                )
                            ));
                            let _ = service
                                .handle(Command::Resume { run_id: id.clone() })
                                .await
                                .unwrap();
                        }
                        id.clone()
                    }
                };
                let end = tokio::time::timeout(life, rest(&service, &id)).await;
                if let Ok(run) = &end {
                    last = format!(
                        "{round} {:?} {:?} {:?}",
                        run.summary, run.pause_reason, run.rows
                    );
                }
                let Ok(run) = end else {
                    deaths += 1;
                    return None;
                };
                if run
                    .tasks
                    .iter()
                    .any(|task| matches!(task.status, TaskStatus::Failed | TaskStatus::Uncertain))
                {
                    assert!(
                        !run.tasks
                            .iter()
                            .any(|task| task.status == TaskStatus::Uncertain),
                        "{seed}"
                    );
                    let _ = service
                        .handle(Command::Retry {
                            run_id: id,
                            task_ids: None,
                        })
                        .await
                        .unwrap();
                    let _ = tokio::time::timeout(life, sleep(life)).await;
                    return None;
                }
                (run.summary.status == RunStatus::Done).then_some(run)
            })
        });
        let run = done.unwrap_or_else(|| panic!("seed {seed} never finished: {last}"));
        all_done(&run);
        assert_eq!(run.tasks.len(), 100);
        let world = fake.0.lock().unwrap();
        assert_eq!(world.moves, 100, "every change is merged once, seed {seed}");
        let merged = &world.commits[world.branch.as_ref().unwrap()];
        for task in &run.tasks {
            assert!(
                merged.contains_key(&task.title),
                "{} is missing, seed {seed}",
                task.title
            );
        }
        assert_eq!(world.running.values().sum::<u32>(), 0);
    }
    println!("deaths survived: {deaths}");
    assert!(deaths > seeds * 10, "{deaths}");
}

#[test]
fn a_lead_plans_asks_for_more_and_answers() {
    let dir = tempfile::tempdir().unwrap();
    let fake = Fake::default();
    fake.0.lock().unwrap().lead = vec![
        "I will think about it.".into(),
        r#"{"tasks":[{"title":"Read {item}","brief":"Read {item}","items":["a","b","c"]}]}"#.into(),
        r#"Not enough: {"tasks":[{"title":"Compare","brief":"Compare a and b"}]}"#.into(),
        "**All** compared.".into(),
    ];
    runtime().block_on(async {
        let service = open(&fake, &dir.path().join("s.sqlite"));
        let recipe = Recipe {
            lead: Some(agent("claude-code")),
            ..recipe(&[("codex", 1)], Access::Read)
        };
        let run = run_of(service.handle(start(recipe.clone(), 0)).await.unwrap());
        assert_eq!(run.summary.status, RunStatus::Planning);
        let run = rest(&service, &run.summary.id).await;
        all_done(&run);
        assert_eq!(run.answer.as_deref(), Some("**All** compared."));
        assert_eq!(run.tasks.len(), 4);
        {
            let world = fake.0.lock().unwrap();
            let sums = world
                .prompts
                .iter()
                .filter(|(level, _)| *level == Level::Lead)
                .collect::<Vec<_>>();
            assert_eq!(sums.len(), 4);
            assert!(sums[1].1.contains("could not be read"));
            assert!(sums[3].1.contains("Report on Compare"));
        }

        fake.0.lock().unwrap().lead = vec!["no".into(), "no".into(), "no".into()];
        let run = run_of(service.handle(start(recipe, 0)).await.unwrap());
        let run = rest(&service, &run.summary.id).await;
        assert_eq!(run.summary.status, RunStatus::Failed);
        assert_eq!(run.error, Some(SwarmErrorCode::LeadFailed));
    });
}

#[test]
fn a_signed_out_harness_leaves_its_work_to_the_others_or_pauses() {
    let dir = tempfile::tempdir().unwrap();
    let fake = Fake::default();
    fake.0.lock().unwrap().signed_out = vec!["codex".into()];
    runtime().block_on(async {
        let service = open(&fake, &dir.path().join("s.sqlite"));
        let two = recipe(&[("codex", 50), ("pi", 50)], Access::Read);
        let run = run_of(service.handle(start(two, 20)).await.unwrap());
        let run = rest(&service, &run.summary.id).await;
        all_done(&run);
        assert_eq!(run.rows[1].started, 20);

        let one = recipe(&[("codex", 50)], Access::Read);
        let run = run_of(service.handle(start(one, 20)).await.unwrap());
        let id = run.summary.id;
        let run = rest(&service, &id).await;
        assert_eq!(run.pause_reason, Some(PauseReason::NoRows));
        assert_eq!(run.rows[0].blocked, Some(Block::SignIn));

        // Another harness joins while the run waits.
        let joined = Command::SetRows {
            run_id: id.clone(),
            level: Level::Work,
            rows: rows("work", &[("codex", 50), ("hermes", 50)]),
        };
        service.handle(joined).await.unwrap();
        fake.0.lock().unwrap().signed_out.clear();
        service
            .handle(Command::Resume { run_id: id.clone() })
            .await
            .unwrap();
        let run = rest(&service, &id).await;
        all_done(&run);
        assert!(run.rows[0].started.abs_diff(10) <= 3, "{:?}", run.rows);
    });
}

#[test]
fn work_in_the_project_folder_goes_one_by_one_and_is_never_repeated_blindly() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.sqlite");
    let fake = Fake::default();
    let id = runtime().block_on(async {
        let service = open(&fake, &path);
        let run = run_of(
            service
                .handle(start(recipe(&[("acp:goose", 100)], Access::Full), 6))
                .await
                .unwrap(),
        );
        sleep(Duration::from_secs(4)).await;
        run.summary.id
    });
    runtime().block_on(async {
        let service = open(&fake, &path);
        let run = get(&service, &id).await;
        assert_eq!(run.pause_reason, Some(PauseReason::Restart));
        assert_eq!(run.tasks[0].status, TaskStatus::Uncertain);
        service
            .handle(Command::Resume { run_id: id.clone() })
            .await
            .unwrap();
        let run = rest(&service, &id).await;
        assert_eq!((run.summary.status, run.summary.done), (RunStatus::Done, 5));
        assert_eq!(fake.0.lock().unwrap().peak, 1);
        service
            .handle(Command::Retry {
                run_id: id.clone(),
                task_ids: None,
            })
            .await
            .unwrap();
        all_done(&rest(&service, &id).await);
    });
}

#[test]
fn an_agent_cut_off_in_the_project_folder_is_left_to_the_person() {
    let dir = tempfile::tempdir().unwrap();
    let fake = Fake::default();
    fake.0.lock().unwrap().ends = vec![
        Outcome::Limited(None),
        Outcome::Failed("tool crashed".into()),
        Outcome::Unavailable("never started".into()),
        Outcome::Unknown,
    ];
    runtime().block_on(async {
        let service = open(&fake, &dir.path().join("s.sqlite"));
        let command = start(recipe(&[("acp:goose", 100)], Access::Full), 6);
        let run = run_of(service.handle(command).await.unwrap());
        let run = rest(&service, &run.summary.id).await;
        let uncertain: Vec<_> = run
            .tasks
            .iter()
            .filter(|task| task.status == TaskStatus::Uncertain)
            .map(|task| task.note.as_deref())
            .collect();
        let midway = "A usage limit stopped the agent midway.";
        assert_eq!(uncertain, [Some(midway), Some("tool crashed"), None]);
        assert_eq!((run.summary.status, run.summary.done), (RunStatus::Done, 3));
        assert_eq!(fake.0.lock().unwrap().launches["acp:goose"], 7);
    });
}

#[test]
fn work_that_cannot_be_collected_stays_in_its_copy() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.sqlite");
    let fake = Fake::default();
    fake.0.lock().unwrap().locked = true;
    let id = runtime().block_on(async {
        let service = open(&fake, &path);
        let command = start(recipe(&[("codex", 1)], Access::Write), 3);
        let run = run_of(service.handle(command).await.unwrap());
        let run = rest(&service, &run.summary.id).await;
        let lost = |status| status == TaskStatus::Uncertain;
        assert!(run.tasks.iter().all(|task| lost(task.status)));
        run.summary.id
    });
    runtime().block_on(async {
        let service = open(&fake, &path);
        let act = Command::SetConcurrent {
            run_id: id.clone(),
            concurrent: 2,
        };
        service.handle(act).await.unwrap();
        sleep(Duration::from_secs(5)).await;
        assert_eq!(fake.0.lock().unwrap().copies.len(), 3);
        fake.0.lock().unwrap().locked = false;
        let retry = Command::Retry {
            run_id: id.clone(),
            task_ids: None,
        };
        service.handle(retry).await.unwrap();
        all_done(&rest(&service, &id).await);
    });
}

#[test]
fn the_result_branch_is_shared_with_the_person() {
    let dir = tempfile::tempdir().unwrap();
    let fake = Fake::default();
    runtime().block_on(async {
        let service = open(&fake, &dir.path().join("s.sqlite"));
        let mut recipe = recipe(&[("codex", 1)], Access::Write);
        recipe.concurrent = 5;
        let run = run_of(service.handle(start(recipe, 40)).await.unwrap());
        let id = run.summary.id;
        sleep(Duration::from_secs(60)).await;
        {
            // A commit of the person's own on top of what is merged so far.
            let mut world = fake.0.lock().unwrap();
            let tip = world.branch.clone().unwrap();
            let mut files = world.commits[&tip].clone();
            files.insert("by hand".into(), "mine".into());
            let commit = world.commit(files, &tip);
            world.branch = Some(commit);
        }
        sleep(Duration::from_secs(60)).await;
        let run = get(&service, &id).await;
        let before = run.summary.done;
        assert_eq!(run.summary.status, RunStatus::Working);
        assert!(before > 0 && before < 40, "{before}");

        fake.0.lock().unwrap().held = true;
        let run = rest(&service, &id).await;
        assert_eq!(run.pause_reason, Some(PauseReason::Branch));
        let waiting = run
            .tasks
            .iter()
            .filter(|task| task.status == TaskStatus::Merging)
            .count();
        assert!(waiting > 0);
        let moves = fake.0.lock().unwrap().moves;
        sleep(Duration::from_secs(600)).await;
        assert_eq!(fake.0.lock().unwrap().moves, moves);

        fake.0.lock().unwrap().held = false;
        service
            .handle(Command::Resume { run_id: id.clone() })
            .await
            .unwrap();
        all_done(&rest(&service, &id).await);
        let world = fake.0.lock().unwrap();
        let merged = &world.commits[world.branch.as_ref().unwrap()];
        assert_eq!(merged.len(), 41);
        assert_eq!(merged["by hand"], "mine");
    });
}

#[test]
fn the_person_stays_in_charge() {
    let dir = tempfile::tempdir().unwrap();
    let fake = Fake::default();
    runtime().block_on(async {
        let service = open(&fake, &dir.path().join("s.sqlite"));
        let run = run_of(
            service
                .handle(start(recipe(&[("codex", 1)], Access::Write), 60))
                .await
                .unwrap(),
        );
        let id = run.summary.id;
        sleep(Duration::from_secs(20)).await;
        service
            .handle(Command::Pause { run_id: id.clone() })
            .await
            .unwrap();
        let run = rest(&service, &id).await;
        assert_eq!(run.pause_reason, Some(PauseReason::Person));
        let paused = run.summary.done;
        assert!(paused > 0 && paused < 60, "{paused}");
        assert_eq!(
            run.changes
                .as_ref()
                .map(|changes| (changes.files, changes.applied)),
            Some((paused, false))
        );
        let run = run_of(
            service
                .handle(Command::Apply { run_id: id.clone() })
                .await
                .unwrap(),
        );
        assert!(run.changes.unwrap().applied);
        let first = fake.0.lock().unwrap().applied.clone().unwrap();
        let again = service
            .handle(Command::Apply { run_id: id.clone() })
            .await
            .unwrap_err();
        assert_eq!(again.code, SwarmErrorCode::Conflict);

        service
            .handle(Command::SetConcurrent {
                run_id: id.clone(),
                concurrent: 3,
            })
            .await
            .unwrap();
        fake.0.lock().unwrap().peak = 0;
        service
            .handle(Command::Resume { run_id: id.clone() })
            .await
            .unwrap();
        sleep(Duration::from_secs(60)).await;
        let refused = service
            .handle(Command::DeleteRun { run_id: id.clone() })
            .await
            .unwrap_err();
        assert_eq!(refused.code, SwarmErrorCode::Conflict);
        service
            .handle(Command::Stop { run_id: id.clone() })
            .await
            .unwrap();
        let run = rest(&service, &id).await;
        assert_eq!(run.summary.status, RunStatus::Stopped);
        assert!(fake.0.lock().unwrap().peak <= 3);

        service
            .handle(Command::Resume { run_id: id.clone() })
            .await
            .unwrap();
        all_done(&rest(&service, &id).await);
        // The second time only the new part goes into the project.
        service
            .handle(Command::Apply { run_id: id.clone() })
            .await
            .unwrap();
        assert_eq!(fake.0.lock().unwrap().applied.clone().unwrap().0, first.1);

        let task = Command::Task {
            run_id: id.clone(),
            task_id: "t1".into(),
        };
        let Reply::Task { detail } = service.handle(task).await.unwrap() else {
            panic!()
        };
        assert_eq!(
            detail.attempts.last().unwrap().text.as_deref(),
            Some("Report on module 1")
        );
        service
            .handle(Command::DeleteRun { run_id: id.clone() })
            .await
            .unwrap();
        let gone = service
            .handle(Command::Run { run_id: id })
            .await
            .unwrap_err();
        assert_eq!(gone.code, SwarmErrorCode::NotFound);
    });
}

#[test]
fn a_recipe_without_work_or_tasks_is_refused_and_a_saved_one_comes_back() {
    let dir = tempfile::tempdir().unwrap();
    runtime().block_on(async {
        let service = open(&Fake::default(), &dir.path().join("s.sqlite"));
        for bad in [
            start(recipe(&[], Access::Read), 3),
            start(recipe(&[("codex", 0)], Access::Read), 3),
            start(recipe(&[("codex", 1)], Access::Read), 0),
            start(recipe(&[("codex", 1)], Access::Read), 501),
        ] {
            assert_eq!(
                service.handle(bad).await.unwrap_err().code,
                SwarmErrorCode::InvalidArgument
            );
        }
        let wide: Vec<(String, u32)> = (0..60).map(|n| (format!("acp:agent{n}"), 1)).collect();
        let wide: Vec<(&str, u32)> = wide
            .iter()
            .map(|(id, share)| (id.as_str(), *share))
            .collect();
        let wide = recipe(&wide, Access::Full);
        let saved = Command::SaveRecipe {
            id: None,
            name: "Wide".into(),
            recipe: wide.clone(),
        };
        let Reply::Recipes { recipes } = service.handle(saved).await.unwrap() else {
            panic!()
        };
        assert_eq!((recipes.len(), &recipes[0].recipe), (1, &wide));
        let gone = Command::DeleteRecipe {
            id: recipes[0].id.clone(),
        };
        let Reply::Recipes { recipes } = service.handle(gone).await.unwrap() else {
            panic!()
        };
        assert!(recipes.is_empty());
    });
}

async fn feed(service: &SwarmService, run_id: &str) -> Vec<Entry> {
    let command = Command::Feed {
        run_id: run_id.into(),
        before: None,
        after: None,
        limit: Some(100),
    };
    match service.handle(command).await.unwrap() {
        Reply::Feed { entries, .. } => entries,
        other => panic!("{other:?}"),
    }
}

async fn say(service: &SwarmService, run_id: &str, text: &str) -> Result<Reply, SwarmError> {
    let command = Command::Say {
        run_id: run_id.into(),
        text: text.into(),
    };
    service.handle(command).await
}

async fn until(service: &SwarmService, run_id: &str, status: RunStatus) {
    let deadline = Instant::now() + Duration::from_secs(3600);
    while get(service, run_id).await.summary.status != status {
        assert!(Instant::now() < deadline, "never {status:?}");
        sleep(Duration::from_millis(100)).await;
    }
}

/// `kind role number`, one per entry.
fn told(entries: &[Entry]) -> Vec<String> {
    entries
        .iter()
        .map(|entry| {
            let number = entry
                .from
                .number
                .map_or_else(String::new, |n| n.to_string());
            format!("{:?} {:?}{number}", entry.kind, entry.from.role)
        })
        .collect()
}

fn lead_prompts(fake: &Fake) -> Vec<String> {
    let world = fake.0.lock().unwrap();
    let of_lead = world
        .prompts
        .iter()
        .filter(|(level, _)| *level == Level::Lead);
    of_lead.map(|(_, prompt)| prompt.clone()).collect()
}

fn led(work: &[(&str, u32)]) -> Recipe {
    Recipe {
        lead: Some(agent("claude-code")),
        ..recipe(work, Access::Read)
    }
}

const TWO: &str = r#"{"tasks":[{"title":"a","brief":"Do a"},{"title":"b","brief":"Do b"}]}"#;

#[test]
fn a_run_reads_as_a_chat_and_agents_pass_notes_on() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.sqlite");
    let fake = Fake::default();
    {
        let mut world = fake.0.lock().unwrap();
        world.lead = vec![TWO.into(), "All done.".into()];
        world.notes = true;
        world.rejects = 1;
    }
    let (id, before) = runtime().block_on(async {
        let service = open(&fake, &path);
        let recipe = Recipe {
            check: rows("check", &[("pi", 1)]),
            concurrent: 1,
            ..led(&[("codex", 1)])
        };
        let run = run_of(service.handle(start(recipe, 0)).await.unwrap());
        let run = rest(&service, &run.summary.id).await;
        all_done(&run);
        let id = run.summary.id.clone();
        let entries = feed(&service, &id).await;
        assert_eq!(
            told(&entries),
            [
                "Goal Person",
                "Plan Lead1",
                "Report Work1",
                "Note Work1",
                "Returned Check1",
                "Report Work1",
                "Note Work1",
                "Accepted Check1",
                "Report Work1",
                "Note Work1",
                "Accepted Check1",
                "Answer Lead1",
            ]
        );
        assert_eq!(run.last_seq, 12);
        assert_eq!(entries[1].count, Some(2));
        assert_eq!(entries[2].text.as_deref(), Some("Report on a"));
        assert_eq!(entries[3].text.as_deref(), Some("a uses tabs"));
        assert_eq!(entries[4].text.as_deref(), Some("No test."));
        assert_eq!(entries[4].about.as_ref().unwrap().role, Role::Work);
        assert_eq!(entries[4].task_title.as_deref(), Some("a"));
        let agents: Vec<_> = run
            .agents
            .iter()
            .map(|agent| (agent.role, agent.number, agent.done, agent.busy))
            .collect();
        assert_eq!(
            agents,
            [
                (Role::Lead, 1, 2, false),
                (Role::Work, 1, 3, false),
                (Role::Check, 1, 3, false),
            ]
        );
        {
            let world = fake.0.lock().unwrap();
            let work: Vec<_> = world
                .prompts
                .iter()
                .filter(|(level, _)| matches!(level, Level::Work | Level::Strong))
                .map(|(_, prompt)| prompt)
                .collect();
            assert!(!work[0].contains("<notes>"));
            // A task reads the notes of the others, not its own.
            assert!(work[2].contains("<notes>\n- a uses tabs\n- a uses tabs\n</notes>"));
            let reviews = world.prompts.iter().filter(|(l, _)| *l == Level::Check);
            assert!(reviews.into_iter().all(|(_, p)| !p.contains("NOTE:")));
        }
        assert!(lead_prompts(&fake)[1].contains("- b uses tabs"));

        let page = |before, after, limit| Command::Feed {
            run_id: id.clone(),
            before,
            after,
            limit,
        };
        for (command, seqs, rest) in [
            (page(None, None, Some(2)), vec![11, 12], true),
            (page(Some(3), None, Some(5)), vec![1, 2], false),
            (page(None, Some(10), Some(1)), vec![11], true),
            (page(None, Some(12), None), vec![], false),
        ] {
            let Reply::Feed { entries, more } = service.handle(command).await.unwrap() else {
                panic!()
            };
            let read: Vec<u64> = entries.iter().map(|entry| entry.seq).collect();
            assert_eq!((read, more), (seqs, rest));
        }
        for bad in [page(Some(3), Some(1), None), page(None, None, Some(101))] {
            let error = service.handle(bad).await.unwrap_err();
            assert_eq!(error.code, SwarmErrorCode::InvalidArgument);
        }
        let missing = Command::Entry {
            run_id: id.clone(),
            seq: 13,
        };
        let error = service.handle(missing).await.unwrap_err();
        assert_eq!(error.code, SwarmErrorCode::NotFound);
        (id, told(&entries))
    });
    runtime().block_on(async {
        let service = open(&fake, &path);
        assert_eq!(told(&feed(&service, &id).await), before);
    });
}

#[test]
fn places_are_numbered_and_taken_again() {
    let dir = tempfile::tempdir().unwrap();
    let fake = Fake::default();
    runtime().block_on(async {
        let service = open(&fake, &dir.path().join("s.sqlite"));
        let recipe = Recipe {
            concurrent: 3,
            ..recipe(&[("codex", 1)], Access::Read)
        };
        let run = run_of(service.handle(start(recipe, 12)).await.unwrap());
        let run = rest(&service, &run.summary.id).await;
        all_done(&run);
        let numbers: Vec<u32> = run.agents.iter().map(|agent| agent.number).collect();
        assert_eq!(numbers, [1, 2, 3]);
        assert_eq!(run.agents.iter().map(|agent| agent.done).sum::<u32>(), 12);
    });
}

#[test]
fn a_number_stays_with_its_model() {
    let dir = tempfile::tempdir().unwrap();
    let fake = Fake::default();
    runtime().block_on(async {
        let service = open(&fake, &dir.path().join("s.sqlite"));
        let recipe = Recipe {
            concurrent: 6,
            ..recipe(&[("codex", 1), ("claude-code", 1)], Access::Read)
        };
        let run = run_of(service.handle(start(recipe, 60)).await.unwrap());
        let id = run.summary.id;
        rest(&service, &id).await;
        let mut held: BTreeMap<u32, String> = BTreeMap::new();
        for entry in feed(&service, &id).await {
            if let (Some(number), Some(harness)) = (entry.from.number, entry.from.harness) {
                let first = held.entry(number).or_insert_with(|| harness.clone());
                assert_eq!(*first, harness, "agent {number}");
            }
        }
        assert!(held.len() >= 6);
    });
}

#[test]
fn what_an_agent_does_is_told_while_it_works() {
    let dir = tempfile::tempdir().unwrap();
    let fake = Fake::default();
    runtime().block_on(async {
        let service = open(&fake, &dir.path().join("s.sqlite"));
        let heard: Arc<Mutex<Vec<String>>> = Arc::default();
        let sink = Arc::clone(&heard);
        service.set_activity_notifier(Arc::new(move |_, _, items| {
            sink.lock()
                .unwrap()
                .extend(items.into_iter().map(|item| item.attempt_id));
        }));
        let command = start(recipe(&[("codex", 1)], Access::Read), 1);
        let id = run_of(service.handle(command).await.unwrap()).summary.id;
        sleep(Duration::from_millis(4500)).await;
        let run = get(&service, &id).await;
        assert_eq!(run.agents[0].activity, Some(running_tests()));
        let run = rest(&service, &id).await;
        assert_eq!(run.agents[0].activity, None);
        assert_eq!(*heard.lock().unwrap(), ["a1"]);
    });
}

#[test]
fn a_message_is_answered_beside_the_agents_at_work() {
    let dir = tempfile::tempdir().unwrap();
    let fake = Fake::default();
    fake.0.lock().unwrap().lead = vec![
        TWO.into(),
        r#"{"reply":"On it","tasks":[{"title":"c","brief":"Do c"}]}"#.into(),
        "Three done.".into(),
    ];
    runtime().block_on(async {
        let service = open(&fake, &dir.path().join("s.sqlite"));
        let recipe = Recipe {
            concurrent: 1,
            ..led(&[("codex", 1)])
        };
        let id = run_of(service.handle(start(recipe, 0)).await.unwrap())
            .summary
            .id;
        until(&service, &id, RunStatus::Working).await;
        say(&service, &id, "Also c").await.unwrap();
        sleep(Duration::from_millis(600)).await;
        // One worker fills the run; the lead still has room.
        assert_eq!(get(&service, &id).await.running, 2);
        let run = rest(&service, &id).await;
        all_done(&run);
        assert_eq!(
            (run.tasks.len(), run.answer.as_deref()),
            (3, Some("Three done."))
        );
        let entries = feed(&service, &id).await;
        let said = entries
            .iter()
            .position(|e| e.kind == EntryKind::Message)
            .unwrap();
        let after = told(&entries[said..]);
        assert_eq!(after[0], "Message Person");
        assert!(after.contains(&"Message Lead1".into()));
        assert!(after.contains(&"Plan Lead1".into()));
        assert!(
            entries
                .iter()
                .all(|e| e.status != Some(EntryStatus::Resumed))
        );
        let prompts = lead_prompts(&fake);
        assert!(prompts[1].contains("<message new=\"true\">\nAlso c"));
        assert!(prompts[2].contains("The person wrote later:"));
    });
}

#[test]
fn a_finished_run_goes_on_when_written_to() {
    let dir = tempfile::tempdir().unwrap();
    let fake = Fake::default();
    fake.0.lock().unwrap().lead = vec![TWO.into(), "Result".into(), "Welcome".into()];
    runtime().block_on(async {
        let service = open(&fake, &dir.path().join("s.sqlite"));
        let run = run_of(
            service
                .handle(start(led(&[("codex", 1)]), 0))
                .await
                .unwrap(),
        );
        let id = run.summary.id;
        all_done(&rest(&service, &id).await);
        say(&service, &id, "Thanks").await.unwrap();
        let run = rest(&service, &id).await;
        all_done(&run);
        assert_eq!(run.answer.as_deref(), Some("Result"));
        assert_eq!(lead_prompts(&fake).len(), 3);
        let entries = feed(&service, &id).await;
        assert_eq!(entries.last().unwrap().text.as_deref(), Some("Welcome"));

        let one = Recipe {
            concurrent: 1,
            ..recipe(&[("codex", 1)], Access::Read)
        };
        let id = run_of(service.handle(start(one, 1)).await.unwrap())
            .summary
            .id;
        all_done(&rest(&service, &id).await);
        let empty = say(&service, &id, " \n ").await.unwrap_err();
        assert_eq!(empty.code, SwarmErrorCode::InvalidArgument);
        let many = say(&service, &id, &"x\n".repeat(500)).await.unwrap_err();
        assert_eq!(many.code, SwarmErrorCode::InvalidArgument);
        say(&service, &id, "c\n\nd").await.unwrap();
        let run = rest(&service, &id).await;
        all_done(&run);
        assert_eq!(run.tasks.len(), 3);
        let entries = feed(&service, &id).await;
        assert_eq!(
            told(&entries),
            [
                "Goal Person",
                "Plan Person",
                "Report Work1",
                "Status Host",
                "Message Person",
                "Plan Person",
                "Report Work1",
                "Report Work1",
                "Status Host",
            ]
        );
        assert_eq!(entries[5].count, Some(2));
    });
}

#[test]
fn a_message_that_meets_the_result_is_not_lost() {
    let dir = tempfile::tempdir().unwrap();
    let fake = Fake::default();
    fake.0.lock().unwrap().lead = vec![TWO.into(), "First".into(), "Noted".into()];
    runtime().block_on(async {
        let service = open(&fake, &dir.path().join("s.sqlite"));
        let run = run_of(
            service
                .handle(start(led(&[("codex", 1)]), 0))
                .await
                .unwrap(),
        );
        let id = run.summary.id;
        until(&service, &id, RunStatus::Summing).await;
        say(&service, &id, "One more thing").await.unwrap();
        let run = rest(&service, &id).await;
        all_done(&run);
        assert_eq!(run.answer.as_deref(), Some("First"));
        let entries = feed(&service, &id).await;
        let last: Vec<_> = told(&entries).split_off(entries.len() - 3);
        assert_eq!(last, ["Message Person", "Answer Lead1", "Message Lead1"]);
        assert_eq!(lead_prompts(&fake).len(), 3);
    });
}

#[test]
fn a_message_the_lead_cannot_answer_becomes_tasks() {
    let dir = tempfile::tempdir().unwrap();
    let fake = Fake::default();
    fake.0.lock().unwrap().lead = vec![TWO.into(), "First".into(), "Second".into()];
    runtime().block_on(async {
        let service = open(&fake, &dir.path().join("s.sqlite"));
        let run = run_of(
            service
                .handle(start(led(&[("codex", 1)]), 0))
                .await
                .unwrap(),
        );
        let id = run.summary.id;
        all_done(&rest(&service, &id).await);
        fake.0.lock().unwrap().lead_fails = 3;
        say(&service, &id, "c\nd").await.unwrap();
        let run = rest(&service, &id).await;
        all_done(&run);
        assert_eq!(
            (run.tasks.len(), run.answer.as_deref()),
            (4, Some("Second"))
        );
        let entries = feed(&service, &id).await;
        let plan = entries
            .iter()
            .rfind(|entry| entry.kind == EntryKind::Plan)
            .unwrap();
        assert_eq!((plan.from.role, plan.count), (Role::Person, Some(2)));
    });
}

#[test]
fn a_journal_of_the_first_version_is_read() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.sqlite");
    drop(Journal::open(&path).unwrap());
    let recipe = serde_json::to_string(&led(&[("codex", 1)])).unwrap();
    let events = [
        format!(
            r#"{{"e":"created","workspaceId":"w","title":"T","goal":"G","recipe":{recipe},"phase":"working"}}"#
        ),
        r#"{"e":"planned","tasks":[{"id":"t1","title":"a","brief":"a","stage":"queued","spent":0,"reviews":0,"conflicts":0,"verified":false}]}"#.into(),
        r#"{"e":"started","attempt":{"id":"a1","taskId":"t1","level":"work","rowId":"work-codex","agent":{"harness":"codex"},"sessionId":"s","startedAt":"2026-12-24T10:00:00Z"}}"#.into(),
        r#"{"e":"ended","attemptId":"a1","end":{"outcome":"answer","at":"2026-12-24T10:01:00Z","text":"Old report"}}"#.into(),
        r#"{"e":"task","task":{"id":"t1","title":"a","brief":"a","stage":"done","spent":1,"reviews":0,"conflicts":0,"verified":false,"attempt":"a1"}}"#.into(),
        r#"{"e":"answered","text":"Old result"}"#.into(),
        r#"{"e":"standing","standing":{"is":"done","error":null}}"#.into(),
    ];
    let database = rusqlite::Connection::open(&path).unwrap();
    database
        .execute(
            "INSERT INTO run VALUES ('old', 'w', 'T', 'done', 'x', 'x', 1, 1)",
            [],
        )
        .unwrap();
    for (seq, body) in (1..).zip(&events) {
        database
            .execute(
                "INSERT INTO event VALUES ('old', ?1, '2026-12-24T10:00:00Z', ?2)",
                rusqlite::params![seq, body],
            )
            .unwrap();
    }
    drop(database);
    runtime().block_on(async {
        let service = open(&Fake::default(), &path);
        let run = get(&service, "old").await;
        assert_eq!(
            (run.answer.as_deref(), run.agents.len()),
            (Some("Old result"), 1)
        );
        assert_eq!(
            told(&feed(&service, "old").await),
            ["Goal Person", "Plan Person", "Report Work1", "Answer Host"]
        );
    });
}
