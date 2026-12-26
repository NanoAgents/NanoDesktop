//! Event automations (host v7.2) through the real durable journal: which
//! rules fire, how firings are claimed and recorded, file debouncing and
//! every loop-protection layer. Tauri, watchers and harnesses are left out;
//! `TriggerCore` receives snapshots, batches and instants directly.

use super::*;
use crate::orchestration_api::{
    OrchestrationApiState, SaveGraphRequest, SaveScheduleRequest, SetScheduleEnabledRequest,
    StartRunRequest, save_graph, save_schedule, set_schedule_enabled_at,
};
use crate::orchestration_schedule::{
    BoardTarget, IntervalUnit, MissedRunPolicy, OverlapPolicy, ScheduleDefinition,
    ScheduleOccurrenceOutcome, ScheduleSnapshot, ScheduleTrigger,
};
use piui_orchestration::{
    CompletionOutcome, Coordinator, MAX_TRIGGER_CHAIN_DEPTH, NativeExecutionReference, RunTrigger,
    RunTriggerEvent,
};
use serde_json::json;
use std::collections::BTreeMap;

const WORKSPACE: &str = "workspace";

struct Fixture {
    root: PathBuf,
    state: OrchestrationApiState,
}

impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("piui-triggers-{}", uuid::Uuid::new_v4()));
        let state = OrchestrationApiState::open(&root).expect("opens journal");
        save_graph(&state, system("build")).expect("saves build");
        save_graph(&state, system("deploy")).expect("saves deploy");
        Self { root, state }
    }

    fn snapshot(&self) -> StoreSnapshot {
        self.state.snapshot().expect("snapshot")
    }

    fn automation(&self, id: &str, target: &str, trigger: ScheduleTrigger) -> ScheduleSnapshot {
        let saved = save_schedule(
            &self.state,
            SaveScheduleRequest {
                workspace_id: WORKSPACE.into(),
                expected_revision: None,
                value: definition(id, target, trigger),
            },
        )
        .expect("saves automation");
        set_schedule_enabled_at(
            &self.state,
            SetScheduleEnabledRequest {
                workspace_id: WORKSPACE.into(),
                id: id.into(),
                expected_revision: saved.revision,
                enabled: true,
            },
            DateTime::<Utc>::MIN_UTC,
        )
        .expect("enables automation")
    }

    fn start(&self, run_id: &str, command: &str) -> Run {
        self.state
            .create_run(StartRunRequest {
                workspace_id: WORKSPACE.into(),
                run_id: run_id.into(),
                team_id: format!("{command}-team"),
                pipeline_id: format!("{command}-pipeline"),
                launch_command_id: Some(command.into()),
                inputs: BTreeMap::new(),
                use_pinned_data: false,
            })
            .expect("starts run")
    }

    fn succeed(&self, run_id: &str) -> Run {
        let finished = self.state.update_run_for_test(WORKSPACE, run_id, |run| {
            let revision = run.revision();
            let launch = Coordinator::dispatch_next(
                run,
                revision,
                NativeExecutionReference {
                    id: format!("{}-session", run.id()),
                },
            )
            .expect("dispatches")
            .expect("has a ready step");
            Coordinator::complete_task(
                run,
                launch.run_revision,
                &launch.step_id,
                launch.task_revision,
                &launch.execution.id,
                CompletionOutcome::Succeeded {
                    result_reference: None,
                },
            )
            .expect("completes");
        });
        assert_eq!(finished.status(), RunStatus::Succeeded);
        finished
    }

    fn fail(&self, run_id: &str) -> Run {
        let failed = self
            .state
            .reject_ready_task(WORKSPACE, run_id, "node", 0, "native-turn-failed".into())
            .expect("fails the only step");
        assert_eq!(failed.status(), RunStatus::Failed);
        failed
    }

    fn claim(&self, firing: &EventFiring, now: DateTime<Utc>) -> Option<ScheduleSnapshot> {
        self.claim_run(firing, now).map(|(schedule, _)| schedule)
    }

    fn claim_run(
        &self,
        firing: &EventFiring,
        now: DateTime<Utc>,
    ) -> Option<(ScheduleSnapshot, Option<Run>)> {
        self.state
            .claim_event_occurrence(firing, now, None)
            .expect("claims")
            .map(|claim| (claim.schedule, claim.run))
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn system(id: &str) -> SaveGraphRequest {
    serde_json::from_value(json!({
        "workspaceId": WORKSPACE,
        "profiles": [{"workspaceId": WORKSPACE, "value": {"id": format!("{id}-agent"), "name": "Agent", "harness": "codex", "model": "model", "permissionMode": "read-only", "instructions": "", "toolPolicy": {"rules": []}, "allowedSpawnProfileIds": []}}],
        "team": {"workspaceId": WORKSPACE, "value": {"id": format!("{id}-team"), "name": id, "members": [{"id": "node", "profileId": format!("{id}-agent")}], "sendEdges": [], "observeEdges": [], "orchestratorMemberId": "node"}},
        "pipeline": {"workspaceId": WORKSPACE, "value": {"id": format!("{id}-pipeline"), "name": id, "steps": [{"id": "node", "name": "Task", "assignedMemberId": "node", "instructions": "Work", "dependencyStepIds": []}]}},
        "command": {"workspaceId": WORKSPACE, "value": {"id": id, "name": id, "teamId": format!("{id}-team"), "pipelineId": format!("{id}-pipeline")}}
    }))
    .expect("valid system")
}

fn definition(id: &str, target: &str, trigger: ScheduleTrigger) -> ScheduleDefinition {
    ScheduleDefinition {
        id: id.into(),
        name: format!("Automation {id}"),
        launch_command_id: target.into(),
        trigger,
        missed_run_policy: MissedRunPolicy::Skip,
        overlap_policy: OverlapPolicy::Skip,
        inputs: BTreeMap::new(),
        board_target: None,
    }
}

fn board_system(id: &str) -> SaveGraphRequest {
    serde_json::from_value(json!({
        "workspaceId": WORKSPACE,
        "profiles": [{"workspaceId": WORKSPACE, "value": {"id": format!("{id}-agent"), "name": "Agent", "harness": "codex", "model": "model", "permissionMode": "read-only", "instructions": "", "toolPolicy": {"rules": []}, "allowedSpawnProfileIds": []}}],
        "team": {"workspaceId": WORKSPACE, "value": {"id": format!("{id}-team"), "name": id, "members": [{"id": "node", "profileId": format!("{id}-agent")}], "sendEdges": [], "observeEdges": [], "orchestratorMemberId": "node"}},
        "pipeline": {"workspaceId": WORKSPACE, "value": {"id": format!("{id}-pipeline"), "name": id,
            "steps": [{"id": "node", "name": "Task", "assignedMemberId": "node", "instructions": "Work on {{input.message}}", "dependencyStepIds": []}],
            "inputs": [{"name": "message", "label": "Message", "kind": "long-text", "required": true}]}},
        "command": {"workspaceId": WORKSPACE, "value": {"id": id, "name": id, "teamId": format!("{id}-team"), "pipelineId": format!("{id}-pipeline")}}
    }))
    .expect("valid board system")
}

fn teammate_draft(handle: &str, command: &str) -> crate::teammates_api::TeammateDraftV1 {
    serde_json::from_value(json!({
        "handle": handle,
        "name": "Board worker",
        "color": "#7c3aed",
        "avatar": "BW",
        "role": "Works scheduled board items.",
        "body": {"type": "pipeline", "launchCommandId": command},
        "cardInput": {"type": "auto"},
        "board": {"read": true, "comment": true, "create": true, "move": false, "claim": false, "assign": true},
        "maxConcurrentRuns": 1,
        "wake": {"onAssign": "never", "onMention": false},
        "enabled": true
    }))
    .expect("valid teammate draft")
}

fn run_finished(source: &str, outcomes: &[FinishedOutcome]) -> ScheduleTrigger {
    ScheduleTrigger::Event {
        event: EventTrigger::RunFinished {
            launch_command_id: source.into(),
            outcomes: outcomes.to_vec(),
        },
    }
}

fn files_changed(include: &[&str], exclude: &[&str], debounce_seconds: u32) -> ScheduleTrigger {
    ScheduleTrigger::Event {
        event: EventTrigger::FilesChanged {
            include: include.iter().map(|value| (*value).to_owned()).collect(),
            exclude: exclude.iter().map(|value| (*value).to_owned()).collect(),
            debounce_seconds,
        },
    }
}

fn at(value: &str) -> DateTime<Utc> {
    value.parse().expect("valid instant")
}

fn seconds(base: DateTime<Utc>, value: i64) -> DateTime<Utc> {
    base + chrono::Duration::seconds(value)
}

fn batch(paths: &[&str]) -> ChangeBatch {
    ChangeBatch {
        paths: paths.iter().map(|path| (*path).to_owned()).collect(),
        overflow: false,
    }
}

fn last_outcome(schedule: &ScheduleSnapshot) -> ScheduleOccurrenceOutcome {
    schedule
        .last_occurrence
        .as_ref()
        .expect("recorded occurrence")
        .outcome
}

#[test]
fn paired_browser_run_cannot_activate_a_later_completion_rule() {
    let fixture = Fixture::new();
    let run = fixture.start("remote", "build");
    assert!(crate::board_sessions::local_board_run(Some(&run)));
    assert!(!crate::board_sessions::local_board_run(None));
    let remote = fixture
        .state
        .create_scoped_run(
            StartRunRequest {
                workspace_id: WORKSPACE.into(),
                run_id: "remote".into(),
                team_id: "build-team".into(),
                pipeline_id: "build-pipeline".into(),
                launch_command_id: Some("build".into()),
                inputs: BTreeMap::new(),
                use_pinned_data: false,
            },
            None,
            crate::orchestration_api::WorkbenchCaller::PairedBrowser,
        )
        .unwrap();
    assert!(!crate::board_sessions::local_board_run(Some(&remote)));
    fixture.automation(
        "after-build",
        "deploy",
        run_finished("build", &[FinishedOutcome::Succeeded]),
    );
    let snapshot = fixture.snapshot();
    let workspace = snapshot.workspace(WORKSPACE).unwrap();
    assert!(
        super::finished_firings(workspace, &remote, FinishedOutcome::Succeeded, Utc::now())
            .is_empty()
    );
}

#[test]
fn a_finished_run_fires_only_matching_rules_once_with_its_identity() {
    let fixture = Fixture::new();
    let enabled = fixture.automation(
        "after-build",
        "deploy",
        run_finished("build", &[FinishedOutcome::Succeeded]),
    );
    assert!(enabled.enabled);
    assert_eq!(enabled.next_due_at, None, "event rules are never due");
    fixture.automation(
        "on-failure",
        "deploy",
        run_finished("build", &[FinishedOutcome::Failed]),
    );
    let t0 = at("2026-09-27T10:00:00Z");
    let mut core = TriggerCore::new(&fixture.snapshot(), t0);

    fixture.start("build-1", "build");
    assert!(
        core.observe(&fixture.snapshot(), Instant::now(), t0)
            .is_empty()
    );
    fixture.succeed("build-1");
    let firings = core.observe(&fixture.snapshot(), Instant::now(), t0);
    assert_eq!(firings.len(), 1, "{firings:?}");
    let firing = &firings[0];
    assert_eq!(firing.schedule_id, "after-build");
    assert_eq!(
        firing.cause,
        EventCause::RunFinished {
            source_run_id: "build-1".into()
        }
    );
    assert_eq!(firing.chain_depth, 1);
    // Observing the same generation again fires nothing new.
    assert!(
        core.observe(&fixture.snapshot(), Instant::now(), t0)
            .is_empty()
    );

    let (schedule, run) = fixture.claim_run(firing, t0).expect("claims the firing");
    let run = run.expect("starts a run");
    assert_eq!(last_outcome(&schedule), ScheduleOccurrenceOutcome::Started);
    let occurrence = schedule.last_occurrence.expect("occurrence");
    assert_eq!(occurrence.run_id.as_deref(), Some(run.id()));
    assert_eq!(occurrence.source_run_id.as_deref(), Some("build-1"));
    assert_eq!(occurrence.chain_depth, Some(1));
    assert_eq!(
        run.definition()
            .launch_command
            .as_ref()
            .map(|command| command.id.as_str()),
        Some("deploy")
    );
    assert_eq!(
        run.trigger(),
        Some(&RunTrigger::Event {
            schedule_id: "after-build".into(),
            schedule_name: "Automation after-build".into(),
            occurrence_id: run.id().to_owned(),
            event: RunTriggerEvent::RunFinished,
            source_run_id: Some("build-1".into()),
            chain_depth: 1,
        })
    );
    // A repeated claim of the same finished run is a no-op.
    assert!(fixture.claim(firing, seconds(t0, 1)).is_none());

    // The failure rule reacts to a failed build only; unwatched runs are quiet.
    fixture.start("build-2", "build");
    fixture.start("deploy-1", "deploy");
    core.observe(&fixture.snapshot(), Instant::now(), t0);
    fixture.fail("build-2");
    let revision = fixture
        .state
        .get_run(WORKSPACE, "deploy-1")
        .expect("reads")
        .expect("exists")
        .revision();
    fixture
        .state
        .commit_cancel_after_native_stop(WORKSPACE, "deploy-1", revision, None)
        .expect("cancels");
    let firings = core.observe(&fixture.snapshot(), Instant::now(), t0);
    assert_eq!(
        firings
            .iter()
            .map(|firing| firing.schedule_id.as_str())
            .collect::<Vec<_>>(),
        vec!["on-failure"]
    );

    // Everything above is durable.
    let reopened = OrchestrationApiState::open(&fixture.root).expect("reopens");
    let store = reopened.snapshot().expect("snapshot");
    let workspace = store.workspace(WORKSPACE).expect("workspace");
    let stored = workspace
        .runs
        .iter()
        .find(|candidate| candidate.id() == run.id())
        .expect("persisted run");
    assert_eq!(stored.trigger(), run.trigger());
    assert_eq!(
        workspace
            .schedules
            .iter()
            .find(|schedule| schedule.value.id == "after-build")
            .map(|schedule| schedule.occurrences.len()),
        Some(1)
    );
}

#[test]
fn a_pipeline_that_restarts_itself_stops_at_the_chain_limit() {
    let fixture = Fixture::new();
    fixture.automation(
        "again",
        "deploy",
        run_finished(
            "deploy",
            &[
                FinishedOutcome::Succeeded,
                FinishedOutcome::Failed,
                FinishedOutcome::Cancelled,
            ],
        ),
    );
    assert_eq!(MAX_TRIGGER_CHAIN_DEPTH, 3);
    let t0 = at("2026-09-27T10:00:00Z");
    let mut core = TriggerCore::new(&fixture.snapshot(), t0);
    fixture.start("manual", "deploy");
    fixture.succeed("manual");
    for hop in 1..=4_u8 {
        let firings = core.observe(&fixture.snapshot(), Instant::now(), t0);
        assert_eq!(firings.len(), 1, "hop {hop}");
        assert_eq!(firings[0].chain_depth, hop);
        // Each hop is past the cooldown, so only the depth limit can stop it.
        let now = seconds(t0, i64::from(hop) * (EVENT_COOLDOWN_SECONDS + 1));
        let (schedule, run) = fixture.claim_run(&firings[0], now).expect("claims");
        if hop <= MAX_TRIGGER_CHAIN_DEPTH {
            let run = run.expect("starts a chained run");
            assert_eq!(run.chain_depth(), hop);
            assert_eq!(last_outcome(&schedule), ScheduleOccurrenceOutcome::Started);
            fixture.succeed(run.id());
        } else {
            assert!(run.is_none(), "the fourth hop never starts");
            assert_eq!(
                last_outcome(&schedule),
                ScheduleOccurrenceOutcome::SkippedChainLimit
            );
            assert_eq!(
                schedule
                    .last_occurrence
                    .and_then(|occurrence| occurrence.chain_depth),
                Some(4)
            );
        }
    }
    assert!(
        core.observe(&fixture.snapshot(), Instant::now(), t0)
            .is_empty()
    );
    let store = fixture.snapshot();
    assert_eq!(store.workspace(WORKSPACE).expect("workspace").runs.len(), 4);
}

#[test]
fn cooldown_overlap_pause_and_admission_are_recorded_with_a_reason() {
    let fixture = Fixture::new();
    fixture.automation(
        "after-build",
        "deploy",
        run_finished("build", &[FinishedOutcome::Succeeded]),
    );
    let t0 = at("2026-09-27T10:00:00Z");
    let firing = |source: &str| EventFiring {
        workspace_id: WORKSPACE.into(),
        schedule_id: "after-build".into(),
        trigger_revision: 0,
        cause: EventCause::RunFinished {
            source_run_id: source.into(),
        },
        observed_at: t0,
        chain_depth: 1,
    };
    let (started, run) = fixture.claim_run(&firing("b1"), t0).expect("claims");
    assert_eq!(last_outcome(&started), ScheduleOccurrenceOutcome::Started);
    assert!(run.is_some());
    let cooled = fixture
        .claim(&firing("b2"), seconds(t0, 5))
        .expect("records");
    assert_eq!(
        last_outcome(&cooled),
        ScheduleOccurrenceOutcome::SkippedCooldown
    );
    // Past the cooldown the first run is still active: overlap skip.
    let overlapping = fixture
        .claim(&firing("b3"), seconds(t0, 40))
        .expect("records");
    assert_eq!(
        last_outcome(&overlapping),
        ScheduleOccurrenceOutcome::SkippedOverlap
    );

    assert!(fixture.state.set_automations_paused(true).expect("pauses"));
    let paused = fixture
        .claim(&firing("b4"), seconds(t0, 80))
        .expect("records");
    assert_eq!(
        last_outcome(&paused),
        ScheduleOccurrenceOutcome::SkippedPaused
    );
    assert!(
        fixture
            .state
            .set_automations_paused(false)
            .expect("resumes")
    );

    let refused = fixture
        .state
        .claim_event_occurrence(&firing("b5"), seconds(t0, 120), Some("runtime-unavailable"))
        .expect("claims")
        .expect("records");
    let occurrence = refused.schedule.last_occurrence.expect("occurrence");
    assert_eq!(occurrence.outcome, ScheduleOccurrenceOutcome::Failed);
    assert_eq!(
        occurrence.failure_code.as_deref(),
        Some("runtime-unavailable")
    );
    assert!(refused.run.is_none());

    // Stale firings write nothing: an unknown rule, a wrong kind of cause
    // or an older trigger revision.
    let before = fixture.snapshot();
    let mut stale = firing("b6");
    stale.trigger_revision = 7;
    assert!(fixture.claim(&stale, seconds(t0, 200)).is_none());
    let mut wrong = firing("b7");
    wrong.cause = EventCause::FilesChanged;
    assert!(fixture.claim(&wrong, seconds(t0, 200)).is_none());
    let mut unknown = firing("b8");
    unknown.schedule_id = "missing".into();
    assert!(fixture.claim(&unknown, seconds(t0, 200)).is_none());
    let after = fixture.snapshot();
    assert_eq!(
        before
            .workspace(WORKSPACE)
            .map(|workspace| workspace.schedules[0].revision),
        after
            .workspace(WORKSPACE)
            .map(|workspace| workspace.schedules[0].revision)
    );
}

#[test]
fn event_rules_are_checked_against_the_workspace() {
    let fixture = Fixture::new();
    let save = |value: ScheduleDefinition| {
        save_schedule(
            &fixture.state,
            SaveScheduleRequest {
                workspace_id: WORKSPACE.into(),
                expected_revision: None,
                value,
            },
        )
    };
    let missing_source = save(definition(
        "watch-missing",
        "deploy",
        run_finished("missing", &[FinishedOutcome::Succeeded]),
    ));
    assert_eq!(
        missing_source.map(|_| ()).map_err(|error| error.code),
        Err("invalid")
    );
    let mut coalescing = definition("files", "deploy", files_changed(&["src/**"], &[], 10));
    coalescing.missed_run_policy = MissedRunPolicy::Coalesce;
    assert!(save(coalescing).is_err());
    assert!(
        save(definition(
            "unsafe",
            "deploy",
            files_changed(&["../x"], &[], 10)
        ))
        .is_err()
    );

    fixture.automation(
        "after-build",
        "deploy",
        run_finished("build", &[FinishedOutcome::Succeeded]),
    );
    // A watched pipeline cannot be deleted while a rule waits for it.
    let build = fixture
        .snapshot()
        .workspace(WORKSPACE)
        .and_then(|workspace| {
            workspace
                .launch_commands
                .iter()
                .find(|command| command.value.id == "build")
                .map(|command| command.revision)
        })
        .expect("build command");
    assert_eq!(
        fixture
            .state
            .delete_launch_command_for_test(WORKSPACE, "build", build)
            .map_err(|error| error.code),
        Err("conflict")
    );
}

#[test]
fn a_long_or_multiline_name_never_invalidates_the_run_trigger() {
    let fixture = Fixture::new();
    let mut value = definition(
        "named",
        "deploy",
        run_finished("build", &[FinishedOutcome::Succeeded]),
    );
    value.name = format!("Nightly\nreview {}", "é".repeat(400));
    let saved = save_schedule(
        &fixture.state,
        SaveScheduleRequest {
            workspace_id: WORKSPACE.into(),
            expected_revision: None,
            value,
        },
    )
    .expect("saves");
    set_schedule_enabled_at(
        &fixture.state,
        SetScheduleEnabledRequest {
            workspace_id: WORKSPACE.into(),
            id: "named".into(),
            expected_revision: saved.revision,
            enabled: true,
        },
        DateTime::<Utc>::MIN_UTC,
    )
    .expect("enables");
    let (_, run) = fixture
        .claim_run(
            &EventFiring {
                workspace_id: WORKSPACE.into(),
                schedule_id: "named".into(),
                trigger_revision: 0,
                cause: EventCause::RunFinished {
                    source_run_id: "build-1".into(),
                },
                observed_at: at("2026-09-27T10:00:00Z"),
                chain_depth: 1,
            },
            at("2026-09-27T10:00:00Z"),
        )
        .expect("claims");
    let Some(RunTrigger::Event { schedule_name, .. }) = run.expect("starts").trigger().cloned()
    else {
        panic!("event trigger expected");
    };
    assert!(schedule_name.starts_with("Nightly review "));
    assert!(schedule_name.len() <= 256);
    assert!(!schedule_name.chars().any(char::is_control));
}

#[test]
fn timed_runs_record_their_schedule_and_wait_while_paused() {
    let fixture = Fixture::new();
    let t0 = at("2026-09-27T10:00:00Z");
    let enabled = fixture.automation(
        "hourly",
        "deploy",
        ScheduleTrigger::Interval {
            every: 1,
            unit: IntervalUnit::Hours,
            anchor_at: t0,
            time_zone: "UTC".into(),
        },
    );
    fixture.state.set_automations_paused(true).expect("pauses");
    assert!(
        fixture
            .state
            .claim_due_schedule(WORKSPACE, "hourly", enabled.revision, t0, t0, None)
            .is_err(),
        "no claim while paused"
    );
    fixture
        .state
        .set_automations_paused(false)
        .expect("resumes");
    let claim = fixture
        .state
        .claim_due_schedule(WORKSPACE, "hourly", enabled.revision, t0, t0, None)
        .expect("claims after resume");
    let run = claim.run.expect("starts");
    assert_eq!(
        run.trigger(),
        Some(&RunTrigger::Schedule {
            schedule_id: "hourly".into(),
            schedule_name: "Automation hourly".into(),
            occurrence_id: run.id().to_owned(),
        })
    );
    assert_eq!(run.chain_depth(), 0);
}

#[test]
fn file_bursts_fire_once_after_a_quiet_period() {
    let fixture = Fixture::new();
    fixture.automation(
        "on-src",
        "deploy",
        files_changed(&["src/**/*.ts"], &["src/generated/**"], 5),
    );
    let wall = at("2026-09-27T10:00:00Z");
    let mut core = TriggerCore::new(&fixture.snapshot(), wall).with_fold_case(false);
    assert_eq!(
        core.watched_workspaces(),
        BTreeSet::from([WORKSPACE.to_owned()])
    );
    let base = Instant::now();
    let now = |offset: u64| base + Duration::from_secs(offset);

    core.file_changes(WORKSPACE, &batch(&["src/generated/api.ts"]), now(0), wall);
    core.file_changes(WORKSPACE, &batch(&["README.md"]), now(0), wall);
    core.file_changes(
        WORKSPACE,
        &ChangeBatch {
            paths: Vec::new(),
            overflow: true,
        },
        now(0),
        wall,
    );
    assert_eq!(core.next_deadline(now(0), wall), None, "nothing matched");

    core.file_changes(WORKSPACE, &batch(&["src/a.ts"]), now(1), wall);
    core.file_changes(
        WORKSPACE,
        &batch(&["docs/x.md", "src/app/b.ts"]),
        now(3),
        seconds(wall, 3),
    );
    assert_eq!(core.next_deadline(now(3), seconds(wall, 3)), Some(now(8)));
    assert!(core.due(now(7), seconds(wall, 7)).is_empty());
    let firings = core.due(now(8), seconds(wall, 8));
    assert_eq!(firings.len(), 1);
    assert_eq!(firings[0].cause, EventCause::FilesChanged);
    assert_eq!(
        firings[0].chain_depth, 1,
        "a person's edit is the first hop"
    );
    assert_eq!(firings[0].observed_at, seconds(wall, 3));
    assert!(
        core.due(now(30), seconds(wall, 30)).is_empty(),
        "the burst is spent"
    );

    // The durable claim starts a files-changed run.
    let (schedule, run) = fixture
        .claim_run(&firings[0], seconds(wall, 8))
        .expect("claims");
    assert_eq!(last_outcome(&schedule), ScheduleOccurrenceOutcome::Started);
    let run = run.expect("starts");
    assert!(matches!(
        run.trigger(),
        Some(RunTrigger::Event {
            event: RunTriggerEvent::FilesChanged,
            source_run_id: None,
            chain_depth: 1,
            ..
        })
    ));
}

#[test]
fn a_folder_that_keeps_changing_still_fires_within_a_bound() {
    let fixture = Fixture::new();
    fixture.automation("on-src", "deploy", files_changed(&["src/**"], &[], 2));
    let wall = at("2026-09-27T10:00:00Z");
    let mut core = TriggerCore::new(&fixture.snapshot(), wall);
    let base = Instant::now();
    let mut fired = Vec::new();
    for second in 0..30_u64 {
        let now = base + Duration::from_secs(second);
        core.file_changes(WORKSPACE, &batch(&["src/log.txt"]), now, wall);
        fired.extend(core.due(now, wall));
    }
    // Quiet never comes; the burst still fires after ten quiet periods.
    assert_eq!(fired.len(), 1);
}

#[test]
fn a_rules_own_run_never_retriggers_it_through_file_changes() {
    let fixture = Fixture::new();
    fixture.automation("on-src", "deploy", files_changed(&["src/**"], &[], 2));
    let wall = at("2026-09-27T10:00:00Z");
    let mut core = TriggerCore::new(&fixture.snapshot(), wall);
    let base = Instant::now();
    let now = |offset: u64| base + Duration::from_secs(offset);
    core.file_changes(WORKSPACE, &batch(&["src/a.ts"]), now(0), wall);
    let firing = core.due(now(2), wall).pop().expect("fires");
    let (_, run) = fixture.claim_run(&firing, wall).expect("claims");
    let run = run.expect("starts");
    core.observe(&fixture.snapshot(), now(3), wall);

    // While its run works, the rule ignores the files that run writes.
    core.file_changes(WORKSPACE, &batch(&["src/generated.ts"]), now(4), wall);
    assert_eq!(core.next_deadline(now(4), wall), None);
    fixture.succeed(run.id());
    core.observe(&fixture.snapshot(), now(10), wall);
    // ...and briefly after it ended (late watcher events).
    core.file_changes(WORKSPACE, &batch(&["src/late.ts"]), now(11), wall);
    assert_eq!(core.next_deadline(now(11), wall), None);
    // A later change counts again, once the cooldown has passed.
    let later = seconds(wall, EVENT_COOLDOWN_SECONDS + 20);
    core.file_changes(WORKSPACE, &batch(&["src/edit.ts"]), now(20), later);
    assert!(core.next_deadline(now(20), later).is_some());
}

#[test]
fn an_uncertain_run_does_not_mute_its_file_rule() {
    let fixture = Fixture::new();
    fixture.automation("on-src", "deploy", files_changed(&["src/**"], &[], 2));
    let wall = at("2026-09-27T10:00:00Z");
    let mut core = TriggerCore::new(&fixture.snapshot(), wall);
    let base = Instant::now();
    let now = |offset: u64| base + Duration::from_secs(offset);
    core.file_changes(WORKSPACE, &batch(&["src/a.ts"]), now(0), wall);
    let firing = core.due(now(2), wall).pop().expect("fires");
    let (_, run) = fixture.claim_run(&firing, wall).expect("claims");
    let run = run.expect("starts");
    core.observe(&fixture.snapshot(), now(3), wall);

    fixture
        .state
        .update_run_for_test(WORKSPACE, run.id(), |run| {
            let revision = run.revision();
            let launch = Coordinator::dispatch_next(
                run,
                revision,
                NativeExecutionReference { id: "lost".into() },
            )
            .expect("dispatches")
            .expect("has a ready step");
            Coordinator::mark_task_uncertain(
                run,
                launch.run_revision,
                &launch.step_id,
                launch.task_revision,
                &piui_orchestration::UncertaintyIdentity::Execution("lost".into()),
            )
            .expect("records the unknown outcome");
        });
    core.observe(&fixture.snapshot(), now(10), wall);
    let later = seconds(wall, EVENT_COOLDOWN_SECONDS + 20);
    core.file_changes(WORKSPACE, &batch(&["src/edit.ts"]), now(60), later);
    let firing = core.due(now(62), later).pop().expect("fires again");
    let (schedule, run) = fixture.claim_run(&firing, later).expect("claims");
    assert_eq!(last_outcome(&schedule), ScheduleOccurrenceOutcome::Started);
    assert!(run.is_some());
}

#[test]
fn file_firings_take_the_chain_depth_of_the_runs_that_changed_them() {
    let fixture = Fixture::new();
    fixture.automation("on-src", "deploy", files_changed(&["src/**"], &[], 2));
    fixture.automation(
        "after-build",
        "deploy",
        run_finished("build", &[FinishedOutcome::Succeeded]),
    );
    let wall = at("2026-09-27T10:00:00Z");
    let mut core = TriggerCore::new(&fixture.snapshot(), wall);
    let base = Instant::now();
    let now = |offset: u64| base + Duration::from_secs(offset);

    // A run at depth 2 (an event run started by another chain) is working.
    let (_, deep) = fixture
        .claim_run(
            &EventFiring {
                workspace_id: WORKSPACE.into(),
                schedule_id: "after-build".into(),
                trigger_revision: 0,
                cause: EventCause::RunFinished {
                    source_run_id: "build-x".into(),
                },
                observed_at: wall,
                chain_depth: 2,
            },
            wall,
        )
        .expect("claims");
    let deep = deep.expect("starts");
    assert_eq!(deep.chain_depth(), 2);
    core.observe(&fixture.snapshot(), now(0), wall);
    core.file_changes(WORKSPACE, &batch(&["src/a.ts"]), now(1), wall);
    let firing = core.due(now(3), wall).pop().expect("fires");
    assert_eq!(firing.chain_depth, 3);

    // The same change after a depth-3 run would exceed the limit.
    fixture.succeed(deep.id());
    let (_, deeper) = fixture
        .claim_run(
            &EventFiring {
                workspace_id: WORKSPACE.into(),
                schedule_id: "after-build".into(),
                trigger_revision: 0,
                cause: EventCause::RunFinished {
                    source_run_id: "build-y".into(),
                },
                observed_at: wall,
                chain_depth: 3,
            },
            seconds(wall, EVENT_COOLDOWN_SECONDS + 1),
        )
        .expect("claims");
    assert_eq!(deeper.expect("starts").chain_depth(), 3);
    core.observe(&fixture.snapshot(), now(4), wall);
    let later = seconds(wall, 2 * EVENT_COOLDOWN_SECONDS);
    core.file_changes(WORKSPACE, &batch(&["src/b.ts"]), now(5), later);
    let firing = core.due(now(7), later).pop().expect("fires");
    assert_eq!(firing.chain_depth, 4);
    let skipped = fixture.claim(&firing, later).expect("records");
    assert_eq!(
        last_outcome(&skipped),
        ScheduleOccurrenceOutcome::SkippedChainLimit
    );
}

#[test]
fn the_cooldown_defers_file_firings_instead_of_dropping_them() {
    let fixture = Fixture::new();
    fixture.automation("on-src", "deploy", files_changed(&["src/**"], &[], 2));
    let wall = at("2026-09-27T10:00:00Z");
    let mut core = TriggerCore::new(&fixture.snapshot(), wall);
    let base = Instant::now();
    let now = |offset: u64| base + Duration::from_secs(offset);
    core.file_changes(WORKSPACE, &batch(&["src/a.ts"]), now(0), wall);
    let firing = core.due(now(2), seconds(wall, 2)).pop().expect("fires");
    let (_, run) = fixture
        .claim_run(&firing, seconds(wall, 2))
        .expect("claims");
    fixture.succeed(run.expect("starts").id());
    core.observe(&fixture.snapshot(), now(5), seconds(wall, 5));

    core.file_changes(WORKSPACE, &batch(&["src/b.ts"]), now(10), seconds(wall, 10));
    assert!(
        core.due(now(12), seconds(wall, 12)).is_empty(),
        "cooling down"
    );
    let deadline = core
        .next_deadline(now(12), seconds(wall, 12))
        .expect("pending");
    assert!(deadline >= now(12 + 19), "waits for the cooldown");
    let firings = core.due(now(40), seconds(wall, 40));
    assert_eq!(firings.len(), 1, "fires once the cooldown passed");
}

#[test]
fn paused_or_disabled_rules_watch_and_fire_nothing() {
    let fixture = Fixture::new();
    let enabled = fixture.automation("on-src", "deploy", files_changed(&["src/**"], &[], 2));
    let wall = at("2026-09-27T10:00:00Z");
    let mut core = TriggerCore::new(&fixture.snapshot(), wall);
    let base = Instant::now();
    let now = |offset: u64| base + Duration::from_secs(offset);
    core.file_changes(WORKSPACE, &batch(&["src/a.ts"]), now(0), wall);

    fixture.state.set_automations_paused(true).expect("pauses");
    core.observe(&fixture.snapshot(), now(1), wall);
    assert!(core.watched_workspaces().is_empty());
    assert_eq!(core.next_deadline(now(1), wall), None);
    assert!(core.due(now(5), wall).is_empty());
    core.file_changes(WORKSPACE, &batch(&["src/b.ts"]), now(6), wall);
    fixture
        .state
        .set_automations_paused(false)
        .expect("resumes");
    core.observe(&fixture.snapshot(), now(7), wall);
    assert_eq!(core.watched_workspaces().len(), 1);
    assert!(
        core.due(now(20), wall).is_empty(),
        "paused changes are gone"
    );

    set_schedule_enabled_at(
        &fixture.state,
        SetScheduleEnabledRequest {
            workspace_id: WORKSPACE.into(),
            id: "on-src".into(),
            expected_revision: enabled.revision,
            enabled: false,
        },
        DateTime::<Utc>::MIN_UTC,
    )
    .expect("disables");
    core.observe(&fixture.snapshot(), now(21), wall);
    assert!(core.watched_workspaces().is_empty());
}

#[test]
fn firing_identity_is_stable_per_cause() {
    let wall = at("2026-09-27T10:00:00Z");
    let firing = EventFiring {
        workspace_id: WORKSPACE.into(),
        schedule_id: "rule".into(),
        trigger_revision: 0,
        cause: EventCause::RunFinished {
            source_run_id: "run-1".into(),
        },
        observed_at: wall,
        chain_depth: 1,
    };
    assert_eq!(firing.cause_key(), "run:run-1");
    let files = EventFiring {
        cause: EventCause::FilesChanged,
        ..firing
    };
    assert_eq!(
        files.cause_key(),
        format!("files:{}", wall.timestamp_millis())
    );
}

#[test]
fn board_linked_automations_validate_and_recheck_targets_and_copy_link_on_start() {
    let fixture = Fixture::new();
    save_graph(&fixture.state, board_system("board")).expect("saves board system");
    let saved_at = "2026-09-28T10:00:00.000Z";
    let teammate = crate::teammates_api::save_teammate(
        &fixture.state,
        WORKSPACE,
        teammate_draft("worker", "board"),
        saved_at,
    )
    .expect("saves teammate");
    let target = BoardTarget {
        teammate_id: teammate.id.clone(),
        teammate_revision: teammate.revision,
        ..BoardTarget::default()
    };
    let inputs = || -> BTreeMap<String, serde_json::Value> {
        BTreeMap::from([("message".into(), json!("Scheduled board work"))])
    };
    let save = |value: ScheduleDefinition| {
        save_schedule(
            &fixture.state,
            SaveScheduleRequest {
                workspace_id: WORKSPACE.into(),
                expected_revision: None,
                value,
            },
        )
    };
    let enable = |id: &str, revision: u64| {
        set_schedule_enabled_at(
            &fixture.state,
            SetScheduleEnabledRequest {
                workspace_id: WORKSPACE.into(),
                id: id.into(),
                expected_revision: revision,
                enabled: true,
            },
            DateTime::<Utc>::MIN_UTC,
        )
    };

    let anchor = at("2026-09-27T10:00:00Z");
    let mut timed = definition(
        "board-hourly",
        "board",
        ScheduleTrigger::Interval {
            every: 1,
            unit: IntervalUnit::Hours,
            anchor_at: anchor,
            time_zone: "UTC".into(),
        },
    );
    timed.inputs = inputs();
    timed.board_target = Some(target.clone());

    let mut allow = timed.clone();
    allow.id = "board-allow".into();
    allow.overlap_policy = OverlapPolicy::Allow;
    assert_eq!(save(allow).map(|_| ()).unwrap_err().code, "invalid");

    let mut no_inputs = timed.clone();
    no_inputs.id = "board-no-inputs".into();
    no_inputs.inputs = BTreeMap::new();
    assert_eq!(save(no_inputs).map(|_| ()).unwrap_err().code, "invalid");

    let mut wrong_command = timed.clone();
    wrong_command.id = "board-wrong-command".into();
    wrong_command.launch_command_id = "deploy".into();
    assert_eq!(save(wrong_command).map(|_| ()).unwrap_err().code, "invalid");

    let mut stale_revision = timed.clone();
    stale_revision.id = "board-stale-revision".into();
    stale_revision.board_target = Some(BoardTarget {
        teammate_revision: teammate.revision + 1,
        ..target.clone()
    });
    assert_eq!(
        save(stale_revision).map(|_| ()).unwrap_err().code,
        "invalid"
    );

    let saved = save(timed.clone()).expect("saves timed board automation");
    let enabled = enable("board-hourly", saved.revision).expect("enables timed");
    let claim = fixture
        .state
        .claim_due_schedule(
            WORKSPACE,
            "board-hourly",
            enabled.revision,
            anchor,
            anchor,
            None,
        )
        .expect("claims timed");
    let run = claim.run.clone().expect("starts timed run");
    let occurrence = claim.schedule.last_occurrence.clone().expect("occurrence");
    assert_eq!(occurrence.outcome, ScheduleOccurrenceOutcome::Started);
    assert_eq!(occurrence.board_target, Some(target.clone()));
    assert_eq!(occurrence.run_id.as_deref(), Some(run.id()));
    assert_eq!(
        occurrence.id.as_str(),
        run.id(),
        "run id stays the occurrence id"
    );
    assert_eq!(
        run.inputs().get("message"),
        Some(&json!("Scheduled board work")),
        "the schedule's supplied input is used, never synthesized"
    );
    assert_eq!(
        run.trigger(),
        Some(&RunTrigger::Schedule {
            schedule_id: "board-hourly".into(),
            schedule_name: "Automation board-hourly".into(),
            occurrence_id: occurrence.id.clone(),
        })
    );

    let mut event = definition(
        "board-event",
        "board",
        run_finished("build", &[FinishedOutcome::Succeeded]),
    );
    event.inputs = inputs();
    event.board_target = Some(target.clone());
    let saved_event = save(event).expect("saves event board automation");
    let enabled_event = enable("board-event", saved_event.revision).expect("enables event");
    let event_time = at("2026-09-27T10:01:00Z");
    let firing = EventFiring {
        workspace_id: WORKSPACE.into(),
        schedule_id: "board-event".into(),
        trigger_revision: enabled_event.trigger_revision,
        cause: EventCause::RunFinished {
            source_run_id: "build-happy".into(),
        },
        observed_at: event_time,
        chain_depth: 1,
    };
    let (event_schedule, event_run) = fixture
        .claim_run(&firing, event_time)
        .expect("claims event");
    let event_run = event_run.expect("starts event run");
    let event_occurrence = event_schedule
        .last_occurrence
        .clone()
        .expect("event occurrence");
    assert_eq!(event_occurrence.outcome, ScheduleOccurrenceOutcome::Started);
    assert_eq!(event_occurrence.board_target, Some(target.clone()));
    assert_eq!(event_occurrence.run_id.as_deref(), Some(event_run.id()));
    assert_eq!(event_run.id(), event_occurrence.id.as_str());
    assert!(
        matches!(
            event_run.trigger(),
            Some(RunTrigger::Event {
                schedule_id,
                occurrence_id,
                event: RunTriggerEvent::RunFinished,
                chain_depth: 1,
                ..
            }) if schedule_id.as_str() == "board-event"
                && occurrence_id.as_str() == event_run.id()
        ),
        "the normal event trigger shape is unchanged"
    );

    let mut disabled = definition(
        "board-enable-stale",
        "board",
        files_changed(&["src/**"], &[], 10),
    );
    disabled.inputs = inputs();
    disabled.board_target = Some(target.clone());
    let disabled_saved = save(disabled).expect("saves disabled board automation");

    let mut draft = teammate_draft("worker", "board");
    draft.id = Some(teammate.id.clone());
    draft.expected_revision = Some(teammate.revision);
    draft.name = "Renamed worker".into();
    let updated = crate::teammates_api::save_teammate(
        &fixture.state,
        WORKSPACE,
        draft,
        "2026-09-28T10:05:00.000Z",
    )
    .expect("updates teammate revision");
    assert_eq!(updated.revision, teammate.revision + 1);

    assert_eq!(
        enable("board-enable-stale", disabled_saved.revision)
            .map(|_| ())
            .unwrap_err()
            .code,
        "invalid",
        "enabling rechecks the stored target revision"
    );
    let mut stale_save = timed.clone();
    stale_save.id = "board-stale-save".into();
    assert_eq!(
        save(stale_save).map(|_| ()).unwrap_err().code,
        "invalid",
        "saving rechecks the target revision"
    );

    let due = claim.schedule.next_due_at.expect("next due");
    let stale_timed = fixture
        .state
        .claim_due_schedule(
            WORKSPACE,
            "board-hourly",
            claim.schedule.revision,
            due,
            anchor,
            None,
        )
        .expect("records stale timed claim");
    assert!(stale_timed.run.is_none());
    let occurrence = stale_timed
        .schedule
        .last_occurrence
        .clone()
        .expect("occurrence");
    assert_eq!(occurrence.outcome, ScheduleOccurrenceOutcome::Failed);
    assert_eq!(
        occurrence.failure_code.as_deref(),
        Some("launch-command-changed")
    );
    assert_eq!(occurrence.board_target, None);
    assert!(!stale_timed.schedule.enabled);

    let stale_firing = EventFiring {
        workspace_id: WORKSPACE.into(),
        schedule_id: "board-event".into(),
        trigger_revision: enabled_event.trigger_revision,
        cause: EventCause::RunFinished {
            source_run_id: "build-stale".into(),
        },
        observed_at: seconds(event_time, 100),
        chain_depth: 1,
    };
    let (stale_event, stale_event_run) = fixture
        .claim_run(&stale_firing, seconds(event_time, 100))
        .expect("records stale event claim");
    assert!(stale_event_run.is_none());
    let occurrence = stale_event.last_occurrence.clone().expect("occurrence");
    assert_eq!(occurrence.outcome, ScheduleOccurrenceOutcome::Failed);
    assert_eq!(
        occurrence.failure_code.as_deref(),
        Some("launch-command-changed")
    );
    assert_eq!(occurrence.board_target, None);
    assert!(!stale_event.enabled);

    let store = fixture.snapshot();
    let workspace = store.workspace(WORKSPACE).expect("workspace");
    for id in ["board-hourly", "board-event"] {
        let schedule = workspace
            .schedules
            .iter()
            .find(|schedule| schedule.value.id == id)
            .expect("stored board schedule");
        assert!(!schedule.enabled);
        assert_eq!(schedule.enabled_launch_command_revision, None);
    }
}

#[test]
fn automation_board_root_resolves_the_started_run_and_revokes_stale_targets() {
    let fixture = Fixture::new();
    save_graph(&fixture.state, board_system("board")).expect("saves board system");
    let teammate = crate::teammates_api::save_teammate(
        &fixture.state,
        WORKSPACE,
        teammate_draft("worker", "board"),
        "2026-09-28T10:00:00.000Z",
    )
    .expect("saves teammate");
    let target = BoardTarget {
        teammate_id: teammate.id.clone(),
        teammate_revision: teammate.revision,
        ..BoardTarget::default()
    };
    let anchor = at("2026-09-27T10:00:00Z");
    let mut timed = definition(
        "board-resolve",
        "board",
        ScheduleTrigger::Interval {
            every: 1,
            unit: IntervalUnit::Hours,
            anchor_at: anchor,
            time_zone: "UTC".into(),
        },
    );
    timed.inputs = BTreeMap::from([("message".into(), json!("Scheduled board work"))]);
    timed.board_target = Some(target.clone());
    let saved = save_schedule(
        &fixture.state,
        SaveScheduleRequest {
            workspace_id: WORKSPACE.into(),
            expected_revision: None,
            value: timed,
        },
    )
    .expect("saves schedule");
    let enabled = set_schedule_enabled_at(
        &fixture.state,
        SetScheduleEnabledRequest {
            workspace_id: WORKSPACE.into(),
            id: "board-resolve".into(),
            expected_revision: saved.revision,
            enabled: true,
        },
        DateTime::<Utc>::MIN_UTC,
    )
    .expect("enables");
    let claim = fixture
        .state
        .claim_due_schedule(
            WORKSPACE,
            "board-resolve",
            enabled.revision,
            anchor,
            anchor,
            None,
        )
        .expect("claims");
    let run = claim.run.expect("starts run");
    let snapshot = fixture.snapshot();
    let workspace = snapshot.workspace(WORKSPACE).expect("workspace");
    let root = crate::orchestration_api::automation_board_root(workspace, &run)
        .expect("resolves")
        .expect("board root");
    assert_eq!(root.schedule_name, "Automation board-resolve");
    assert_eq!(root.teammate_id, teammate.id);

    let mut draft = teammate_draft("worker", "board");
    draft.id = Some(teammate.id.clone());
    draft.expected_revision = Some(teammate.revision);
    draft.name = "Renamed worker".into();
    crate::teammates_api::save_teammate(
        &fixture.state,
        WORKSPACE,
        draft,
        "2026-09-28T10:05:00.000Z",
    )
    .expect("bumps teammate revision");
    let snapshot = fixture.snapshot();
    let workspace = snapshot.workspace(WORKSPACE).expect("workspace");
    let stale = crate::orchestration_api::automation_board_root(workspace, &run);
    assert_eq!(stale, Err("board-target-invalid"));
}

#[test]
fn board_run_engine_observes_a_finished_automation_root_and_finishes_its_card() {
    use crate::board::BoardService;
    use crate::board::ops::RunEnd;
    use crate::board::store::MemoryBoardStore;
    use crate::board_runs::BoardRunCore;
    let fixture = Fixture::new();
    save_graph(&fixture.state, board_system("board")).expect("saves board system");
    let teammate = crate::teammates_api::save_teammate(
        &fixture.state,
        WORKSPACE,
        teammate_draft("worker", "board"),
        "2026-09-28T10:00:00.000Z",
    )
    .expect("saves teammate");
    let anchor = at("2026-09-27T10:00:00Z");
    let mut timed = definition(
        "board-engine",
        "board",
        ScheduleTrigger::Interval {
            every: 1,
            unit: IntervalUnit::Hours,
            anchor_at: anchor,
            time_zone: "UTC".into(),
        },
    );
    timed.inputs = BTreeMap::from([("message".into(), json!("Plan the week"))]);
    timed.board_target = Some(BoardTarget {
        teammate_id: teammate.id.clone(),
        teammate_revision: teammate.revision,
        ..BoardTarget::default()
    });
    let saved = save_schedule(
        &fixture.state,
        SaveScheduleRequest {
            workspace_id: WORKSPACE.into(),
            expected_revision: None,
            value: timed,
        },
    )
    .expect("saves schedule");
    let enabled = set_schedule_enabled_at(
        &fixture.state,
        SetScheduleEnabledRequest {
            workspace_id: WORKSPACE.into(),
            id: "board-engine".into(),
            expected_revision: saved.revision,
            enabled: true,
        },
        DateTime::<Utc>::MIN_UTC,
    )
    .expect("enables");
    let claim = fixture
        .state
        .claim_due_schedule(
            WORKSPACE,
            "board-engine",
            enabled.revision,
            anchor,
            anchor,
            None,
        )
        .expect("claims");
    let run = claim.run.expect("starts run");
    let service = BoardService::new(Box::new(MemoryBoardStore::default()), false);
    service.set_enabled(WORKSPACE, true).expect("enables board");
    let root = service
        .ensure_automation_root(
            WORKSPACE,
            run.id(),
            "Automation board-engine",
            &teammate.id,
            false,
        )
        .expect("creates root");
    let mut core = BoardRunCore::default();
    assert!(
        core.observe(&fixture.snapshot()).is_empty(),
        "active root is not finished"
    );
    fixture.succeed(run.id());
    let finished = core.observe(&fixture.snapshot());
    assert_eq!(finished.len(), 1, "{finished:?}");
    assert_eq!(finished[0].card_id, root.id);
    assert_eq!(finished[0].run_id, run.id());
    assert_eq!(finished[0].teammate_id, teammate.id);
    service
        .finish_run(
            WORKSPACE,
            &finished[0].card_id,
            &finished[0].run_id,
            Some("worker"),
            &RunEnd::Succeeded {
                result: Some("Delegated the weekly plan".into()),
            },
        )
        .expect("records the root result");
    let board = service.get(WORKSPACE).expect("reads board");
    let root = board.card(&root.id).expect("root remains");
    assert_eq!(root.status, crate::board::model::CardStatus::InReview);
    assert!(root.claim.is_none());
    assert!(
        root.comments
            .iter()
            .any(|comment| comment.body.contains("Delegated the weekly plan"))
    );
    assert!(
        root.comments
            .iter()
            .any(|comment| comment.body.contains("Automation summary"))
    );
    assert!(
        core.observe(&fixture.snapshot()).is_empty(),
        "recorded once"
    );
}

#[test]
fn scheduled_director_identity_is_scoped_to_the_orchestrator_and_revocable() {
    use crate::board::BoardService;
    use crate::board::model::BoardActor;
    use crate::board::store::MemoryBoardStore;
    use crate::workspace_api::BoardBinding;
    use piui_runtime::workspace_runtime::HarnessKind;
    let fixture = Fixture::new();
    save_graph(&fixture.state, board_system("board")).expect("saves board system");
    let mut draft = teammate_draft("worker", "board");
    draft.board.read = true;
    draft.board.comment = true;
    draft.board.create = true;
    draft.board.assign = true;
    let teammate = crate::teammates_api::save_teammate(
        &fixture.state,
        WORKSPACE,
        draft,
        "2026-09-28T10:00:00.000Z",
    )
    .expect("saves teammate");
    let anchor = at("2026-09-27T10:00:00Z");
    let mut timed = definition(
        "board-director",
        "board",
        ScheduleTrigger::Interval {
            every: 1,
            unit: IntervalUnit::Hours,
            anchor_at: anchor,
            time_zone: "UTC".into(),
        },
    );
    timed.inputs = BTreeMap::from([("message".into(), json!("Plan the week"))]);
    timed.board_target = Some(BoardTarget {
        teammate_id: teammate.id.clone(),
        teammate_revision: teammate.revision,
        ..BoardTarget::default()
    });
    let saved = save_schedule(
        &fixture.state,
        SaveScheduleRequest {
            workspace_id: WORKSPACE.into(),
            expected_revision: None,
            value: timed,
        },
    )
    .expect("saves schedule");
    let enabled = set_schedule_enabled_at(
        &fixture.state,
        SetScheduleEnabledRequest {
            workspace_id: WORKSPACE.into(),
            id: "board-director".into(),
            expected_revision: saved.revision,
            enabled: true,
        },
        DateTime::<Utc>::MIN_UTC,
    )
    .expect("enables");
    let claim = fixture
        .state
        .claim_due_schedule(
            WORKSPACE,
            "board-director",
            enabled.revision,
            anchor,
            anchor,
            None,
        )
        .expect("claims");
    let run = claim.run.expect("starts run");
    let service = BoardService::new(Box::new(MemoryBoardStore::default()), false);
    service.set_enabled(WORKSPACE, true).expect("enables board");
    let root = service
        .ensure_automation_root(
            WORKSPACE,
            run.id(),
            "Automation board-director",
            &teammate.id,
            false,
        )
        .expect("creates root");
    let board = service.get(WORKSPACE).expect("board");
    let binding = |member: &str| BoardBinding {
        workspace_id: WORKSPACE.into(),
        session_id: "session".into(),
        harness: HarnessKind::Codex,
        run_id: Some(run.id().into()),
        member_id: Some(member.into()),
        profile_id: Some("board-agent".into()),
    };
    let snapshot = fixture.snapshot();
    let workspace = snapshot.workspace(WORKSPACE).expect("workspace");
    let (actor, permissions, _, director, max_children) =
        crate::board_sessions::agent_identity(&binding("node"), &board, Some(workspace));
    assert_eq!(permissions, teammate.board);
    assert_eq!(director.as_deref(), Some(root.id.as_str()));
    assert_eq!(max_children, 8);
    assert!(
        matches!(actor, BoardActor::RunMember { teammate_id: Some(ref id), .. } if id == &teammate.id)
    );
    let (_, permissions, _, director, _max_children) =
        crate::board_sessions::agent_identity(&binding("other-step"), &board, Some(workspace));
    assert_eq!(
        permissions,
        piui_orchestration::BoardPermissions::READ_COMMENT
    );
    assert_eq!(director, None);

    let mut update = teammate_draft("worker", "board");
    update.id = Some(teammate.id.clone());
    update.expected_revision = Some(teammate.revision);
    update.board.create = true;
    update.board.assign = true;
    update.name = "Renamed worker".into();
    crate::teammates_api::save_teammate(
        &fixture.state,
        WORKSPACE,
        update,
        "2026-09-28T10:05:00.000Z",
    )
    .expect("bumps teammate revision");
    let snapshot = fixture.snapshot();
    let workspace = snapshot.workspace(WORKSPACE).expect("workspace");
    let (_, permissions, _, director, _max_children) =
        crate::board_sessions::agent_identity(&binding("node"), &board, Some(workspace));
    assert_eq!(
        permissions,
        piui_orchestration::BoardPermissions::READ_COMMENT
    );
    assert_eq!(director, None);
}

#[test]
fn board_review_run_is_created_once_from_worker_results_without_board_tool() {
    use crate::board_automation::{ANSWER_STEP, CardResult, review_id, submit_review};
    let result = |number: u64, text: &str| CardResult {
        number,
        assignment: format!("Assignment {number}"),
        text: text.into(),
    };
    let fixture = Fixture::new();
    save_graph(&fixture.state, board_system("board")).expect("saves board system");
    let mut draft = teammate_draft("worker", "board");
    draft.board.read = true;
    draft.board.comment = true;
    draft.board.create = true;
    draft.board.assign = true;
    let teammate = crate::teammates_api::save_teammate(
        &fixture.state,
        WORKSPACE,
        draft,
        "2026-09-28T10:00:00.000Z",
    )
    .expect("saves teammate");
    let anchor = at("2026-09-27T10:00:00Z");
    let mut timed = definition(
        "board-review",
        "board",
        ScheduleTrigger::Interval {
            every: 1,
            unit: IntervalUnit::Hours,
            anchor_at: anchor,
            time_zone: "UTC".into(),
        },
    );
    timed.inputs = BTreeMap::from([("message".into(), json!("Plan the week"))]);
    timed.board_target = Some(BoardTarget {
        teammate_id: teammate.id.clone(),
        teammate_revision: teammate.revision,
        ..BoardTarget::default()
    });
    let saved = save_schedule(
        &fixture.state,
        SaveScheduleRequest {
            workspace_id: WORKSPACE.into(),
            expected_revision: None,
            value: timed,
        },
    )
    .expect("saves schedule");
    let enabled = set_schedule_enabled_at(
        &fixture.state,
        SetScheduleEnabledRequest {
            workspace_id: WORKSPACE.into(),
            id: "board-review".into(),
            expected_revision: saved.revision,
            enabled: true,
        },
        DateTime::<Utc>::MIN_UTC,
    )
    .expect("enables");
    let claimed = fixture
        .state
        .claim_due_schedule(
            WORKSPACE,
            "board-review",
            enabled.revision,
            anchor,
            anchor,
            None,
        )
        .expect("claims");
    let run = claimed.run.expect("starts root run");
    fixture.succeed(run.id());
    let allowed = |text: &str| {
        let snapshot = fixture.state.snapshot().expect("snapshot");
        crate::board_automation::review_allowed(
            snapshot.workspace(WORKSPACE).expect("workspace"),
            run.id(),
            &[result(1, text)],
            &review_id(run.id(), 0),
        )
    };
    assert!(allowed(" ").is_err(), "a review needs every result");
    allowed("Worker result with numbers").expect("the review may start");
    let review = submit_review(
        &fixture.state,
        WORKSPACE,
        run.id(),
        &[result(1, "Worker result with numbers"), result(2, "Prices")],
        Some("#2: add sources"),
        &review_id(run.id(), 0),
    )
    .expect("creates review run");
    assert_eq!(review.id(), review_id(run.id(), 0));
    assert_eq!(review.status(), RunStatus::Running);
    assert!(
        review
            .definition()
            .pipeline
            .steps
            .iter()
            .all(|step| step.executor_kind() == piui_orchestration::ExecutorKind::Llm)
    );
    assert!(
        review
            .definition()
            .profiles
            .iter()
            .all(|profile| profile.permission_mode == piui_orchestration::PermissionMode::ReadOnly)
    );
    assert!(
        review
            .inputs()
            .get("result_1")
            .and_then(|v| v.as_str())
            .is_some_and(
                |text| text.contains("Worker result with numbers") && text.contains("Assignment 1")
            )
    );
    let text = |name: &str| {
        review.inputs()[name]
            .as_str()
            .unwrap_or_default()
            .to_owned()
    };
    assert!(text("request").contains("Plan the week"));
    let task = run.initial_definition().pipeline.steps[0]
        .instructions
        .trim();
    assert!(
        text("request").contains(task),
        "the director's own task is part of the request"
    );
    assert!(text("previous_review").contains("add sources"));
    let steps = &review.definition().pipeline.steps;
    assert_eq!(
        steps.len(),
        2,
        "several results are merged before the review"
    );
    assert_eq!(steps[0].id, ANSWER_STEP);
    assert_eq!(steps[1].dependency_step_ids, [ANSWER_STEP]);
    assert!(matches!(
        review.trigger(),
        Some(RunTrigger::Board { card_id, teammate_id, .. })
            if card_id == &format!("automation-{}", run.id()) && teammate_id == &teammate.id
    ));
    let duplicate = submit_review(
        &fixture.state,
        WORKSPACE,
        run.id(),
        &[result(1, "Again")],
        None,
        &review_id(run.id(), 0),
    );
    assert!(
        duplicate.is_err(),
        "the review run is created once per root run"
    );
}

/// `contracts/fixtures/triggers-v7-2.json` is also decoded by the TypeScript
/// contract tests: both sides read and write exactly these shapes.
#[test]
fn golden_json_matches_the_typescript_contracts() {
    use crate::orchestration_api::{
        AutomationsStateRequest, AutomationsStateV7, OrchestrationAutomationsChangedEventV7,
        SetAutomationsPausedRequest, StartRunCommand, StartRunTrigger,
    };
    use crate::orchestration_schedule::ScheduleOccurrence;
    let fixture: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../contracts/fixtures/triggers-v7-2.json"
    ))
    .expect("fixture JSON");
    let items = |key: &str| fixture[key].as_array().cloned().expect("fixture list");
    for schedule in items("schedules") {
        let decoded: ScheduleDefinition =
            serde_json::from_value(schedule.clone()).expect("schedule decodes");
        assert!(decoded.validate(), "{schedule}");
        assert_eq!(serde_json::to_value(&decoded).expect("encodes"), schedule);
    }
    for occurrence in items("occurrences") {
        let decoded: ScheduleOccurrence =
            serde_json::from_value(occurrence.clone()).expect("occurrence decodes");
        assert_eq!(serde_json::to_value(&decoded).expect("encodes"), occurrence);
    }
    for trigger in items("runTriggers") {
        let decoded: RunTrigger = serde_json::from_value(trigger.clone()).expect("trigger decodes");
        assert!(decoded.is_valid(), "{trigger}");
        assert_eq!(serde_json::to_value(&decoded).expect("encodes"), trigger);
    }
    let start: StartRunCommand =
        serde_json::from_value(fixture["startRun"].clone()).expect("start decodes");
    assert!(matches!(
        start.trigger,
        Some(StartRunTrigger::Chat { session_id: Some(ref id) }) if id == "chat-session-1"
    ));
    let mut claimed = fixture["startRun"].clone();
    claimed["trigger"] =
        json!({"kind": "schedule", "scheduleId": "s", "scheduleName": "S", "occurrenceId": "o"});
    assert!(serde_json::from_value::<StartRunCommand>(claimed).is_err());
    let mut without = fixture["startRun"].clone();
    if let Some(object) = without.as_object_mut() {
        object.remove("trigger");
    }
    assert!(
        serde_json::from_value::<StartRunCommand>(without)
            .expect("v6 start")
            .trigger
            .is_none()
    );
    // A chat start may also ask for pinned data (v6.4): both additive fields
    // travel in the same command.
    let mut pinned = fixture["startRun"].clone();
    pinned["usePinnedData"] = json!(true);
    let pinned: StartRunCommand = serde_json::from_value(pinned).expect("pinned start decodes");
    assert!(pinned.use_pinned_data && pinned.trigger.is_some());
    assert!(
        !serde_json::from_value::<StartRunCommand>(fixture["startRun"].clone())
            .expect("start decodes")
            .use_pinned_data
    );
    assert_eq!(
        serde_json::to_value(AutomationsStateV7 { paused: true }).expect("encodes"),
        fixture["automationsState"]
    );
    let set: SetAutomationsPausedRequest =
        serde_json::from_value(fixture["setAutomationsPaused"].clone()).expect("decodes");
    assert!(!set.paused);
    assert!(
        serde_json::from_value::<SetAutomationsPausedRequest>(json!({"paused": true, "all": true}))
            .is_err()
    );
    assert!(serde_json::from_value::<AutomationsStateRequest>(json!({})).is_ok());
    assert!(
        serde_json::from_value::<AutomationsStateRequest>(json!({"workspaceId": "w"})).is_err()
    );
    assert_eq!(
        serde_json::to_value(OrchestrationAutomationsChangedEventV7 {
            protocol: 7,
            event_type: "automationsChanged",
            paused: true,
        })
        .expect("encodes"),
        fixture["automationsEvent"]
    );
}
