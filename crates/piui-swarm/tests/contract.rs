//! `contracts/fixtures/swarm-v2.json` is also read by `swarmClient.test.ts`.

use piui_swarm::model::{
    Activity, ActivityItem, ActivityKind, AgentView, AttemptOutcome, AttemptView, Block, Changes,
    Command, Entry, EntryKind, EntryStatus, Level, PauseReason, Problem, ProblemCode, Recipe,
    Reply, Role, RowFact, RunStatus, RunSummary, RunView, SWARM_PROTOCOL, SavedRecipe, Speaker,
    SwarmErrorCode, TaskDetail, TaskStatus, TaskView,
};
use serde_json::{Value, json};

fn fixture() -> Value {
    serde_json::from_str(include_str!("../../../contracts/fixtures/swarm-v2.json")).unwrap()
}

fn recipe(fixture: &Value) -> Recipe {
    serde_json::from_value(fixture["results"][0]["recipes"][0]["recipe"].clone()).unwrap()
}

fn task() -> TaskView {
    TaskView {
        id: "t1".into(),
        title: "Port a".into(),
        status: TaskStatus::Done,
        attempts: 1,
        level: Some(Level::Work),
        row_id: Some("w1".into()),
        session_id: Some("session-1".into()),
        verified: true,
        note: None,
        files: Some(2),
    }
}

fn summary() -> RunSummary {
    RunSummary {
        id: "run-1".into(),
        workspace_id: "ws".into(),
        title: "Port widgets".into(),
        status: RunStatus::Paused,
        created_at: "2026-12-24T10:00:00Z".into(),
        updated_at: "2026-12-24T10:05:00Z".into(),
        done: 1,
        total: 2,
    }
}

fn fact(row_id: &str) -> RowFact {
    RowFact {
        level: Level::Work,
        row_id: row_id.into(),
        started: 0,
        running: 0,
        done: 0,
        failed: 0,
        blocked: None,
        limited_until: None,
    }
}

fn speaker(role: Role, number: Option<u32>, harness: Option<&str>, model: Option<&str>) -> Speaker {
    Speaker {
        role,
        number,
        harness: harness.map(Into::into),
        model_name: model.map(Into::into),
    }
}

fn entry(seq: u64, minute: u32, kind: EntryKind, from: Speaker) -> Entry {
    Entry {
        seq,
        at: format!("2026-12-24T10:0{minute}:00Z"),
        kind,
        from,
        about: None,
        task_id: None,
        task_title: None,
        text: None,
        cut: false,
        count: None,
        titles: None,
        status: None,
        pause_reason: None,
    }
}

fn feed() -> Vec<Entry> {
    let worker = || speaker(Role::Work, Some(1), Some("codex"), Some("Work model"));
    let about_t1 = |entry: Entry| Entry {
        task_id: Some("t1".into()),
        task_title: Some("Port a".into()),
        ..entry
    };
    let lead = speaker(Role::Lead, Some(1), Some("claude-code"), Some("Lead model"));
    let check = speaker(Role::Check, Some(1), Some("claude-code"), None);
    vec![
        Entry {
            count: Some(2),
            titles: Some(vec!["Port a".into(), "Port b".into()]),
            ..entry(2, 1, EntryKind::Plan, lead)
        },
        about_t1(Entry {
            text: Some("Ported.".into()),
            cut: true,
            ..entry(3, 2, EntryKind::Report, worker())
        }),
        about_t1(Entry {
            about: Some(worker()),
            text: Some("No test.".into()),
            ..entry(4, 3, EntryKind::Returned, check)
        }),
        Entry {
            status: Some(EntryStatus::Paused),
            pause_reason: Some(PauseReason::NoRows),
            ..entry(
                5,
                4,
                EntryKind::Status,
                speaker(Role::Host, None, None, None),
            )
        },
    ]
}

fn agents() -> Vec<AgentView> {
    let lead = AgentView {
        role: Role::Lead,
        number: 1,
        busy: false,
        done: 1,
        attempt_id: "a1".into(),
        level: Level::Lead,
        row_id: None,
        harness: "claude-code".into(),
        model_name: Some("Lead model".into()),
        session_id: "session-9".into(),
        task_id: None,
        outcome: AttemptOutcome::Answer,
        started_at: "2026-12-24T10:00:00Z".into(),
        ended_at: Some("2026-12-24T10:01:00Z".into()),
        activity: None,
    };
    let work = AgentView {
        role: Role::Work,
        busy: true,
        attempt_id: "a3".into(),
        level: Level::Strong,
        row_id: Some("w1".into()),
        harness: "codex".into(),
        model_name: Some("Work model".into()),
        session_id: "session-3".into(),
        task_id: Some("t2".into()),
        outcome: AttemptOutcome::Running,
        started_at: "2026-12-24T10:02:00Z".into(),
        ended_at: None,
        activity: Some(Activity {
            kind: ActivityKind::Tool,
            tool_name: Some("bash".into()),
            label: Some("Command".into()),
            title: Some("pnpm test".into()),
        }),
        ..lead.clone()
    };
    vec![lead, work]
}

#[test]
fn what_agents_do_is_written_as_the_window_reads_it() {
    let fixture = fixture();
    let thinking = Activity {
        kind: ActivityKind::Thinking,
        tool_name: None,
        label: None,
        title: None,
    };
    let read = Activity {
        kind: ActivityKind::Tool,
        tool_name: Some("read".into()),
        label: Some("Read".into()),
        title: Some("src/a.ts".into()),
    };
    let items = vec![
        ActivityItem {
            attempt_id: "a3".into(),
            activity: thinking,
        },
        ActivityItem {
            attempt_id: "a4".into(),
            activity: read,
        },
    ];
    assert_eq!(
        serde_json::to_value(items).unwrap(),
        fixture["activity"]["items"]
    );
    assert_eq!(fixture["activity"]["protocol"], json!(SWARM_PROTOCOL));
    assert_eq!(fixture["changed"]["protocol"], json!(SWARM_PROTOCOL));
}

#[test]
fn every_command_is_understood_and_an_unknown_field_is_not() {
    let fixture = fixture();
    for command in fixture["commands"].as_array().unwrap() {
        let read: Command = serde_json::from_value(command.clone())
            .unwrap_or_else(|error| panic!("{command}: {error}"));
        let safe = fixture["safeModeCommands"]
            .as_array()
            .unwrap()
            .contains(&command["type"]);
        assert_eq!(read.reads_only(), safe, "{command}");
        if command.as_object().unwrap().len() > 1 {
            let mut wrong = command.clone();
            wrong["surprise"] = json!(true);
            assert!(
                serde_json::from_value::<Command>(wrong).is_err(),
                "{command}"
            );
        }
    }
    let recipe = recipe(&fixture);
    assert!(recipe.problems().is_empty());
    assert_eq!(
        serde_json::to_value(&recipe).unwrap(),
        fixture["results"][0]["recipes"][0]["recipe"]
    );
}

#[test]
fn every_result_is_written_as_the_window_reads_it() {
    let fixture = fixture();
    let recipe = recipe(&fixture);
    let replies = [
        Reply::Recipes {
            recipes: vec![SavedRecipe {
                id: "recipe-1".into(),
                name: "Pair".into(),
                recipe: recipe.clone(),
                updated_at: "2026-12-24T10:00:00Z".into(),
            }],
        },
        Reply::Check {
            problems: vec![
                Problem::at(ProblemCode::NeedsFullAccess, Level::Work, Some("w2")),
                Problem {
                    code: ProblemCode::CommandNeedsWrite,
                    level: None,
                    row_id: None,
                },
            ],
        },
        Reply::Runs {
            runs: vec![summary()],
        },
        Reply::Run {
            run: Box::new(RunView {
                summary: summary(),
                revision: 7,
                goal: "Port the widgets".into(),
                recipe,
                pause_reason: Some(PauseReason::NoRows),
                tasks: vec![
                    task(),
                    TaskView {
                        id: "t2".into(),
                        title: "Port b".into(),
                        status: TaskStatus::Queued,
                        attempts: 1,
                        level: None,
                        row_id: None,
                        session_id: None,
                        verified: false,
                        note: Some("The check failed.".into()),
                        files: None,
                    },
                ],
                rows: vec![
                    RowFact {
                        started: 2,
                        done: 1,
                        failed: 1,
                        limited_until: Some(1_798_113_600_000),
                        ..fact("w1")
                    },
                    RowFact {
                        blocked: Some(Block::SignIn),
                        ..fact("w2")
                    },
                ],
                running: 0,
                agents: agents(),
                last_seq: 5,
                answer: Some("Half is done.".into()),
                error: Some(SwarmErrorCode::LeadFailed),
                changes: Some(Changes {
                    branch: "swarm/run-1".into(),
                    files: 2,
                    applied: false,
                }),
            }),
        },
        Reply::Task {
            detail: Box::new(TaskDetail {
                task: task(),
                brief: "Port a to TypeScript".into(),
                attempts: vec![AttemptView {
                    id: "a1".into(),
                    level: Level::Work,
                    row_id: Some("w1".into()),
                    harness: "codex".into(),
                    model_name: Some("Work model".into()),
                    session_id: "session-1".into(),
                    outcome: AttemptOutcome::Answer,
                    started_at: "2026-12-24T10:00:00Z".into(),
                    ended_at: Some("2026-12-24T10:01:00Z".into()),
                    text: Some("Ported.".into()),
                }],
            }),
        },
        Reply::Feed {
            entries: feed(),
            more: true,
        },
        Reply::Entry {
            entry: Box::new(Entry {
                text: Some("Also port c".into()),
                ..entry(
                    3,
                    2,
                    EntryKind::Message,
                    speaker(Role::Person, None, None, None),
                )
            }),
        },
        Reply::Ok,
    ];
    assert_eq!(serde_json::to_value(replies).unwrap(), fixture["results"]);
    let codes: Vec<SwarmErrorCode> = serde_json::from_value(fixture["errorCodes"].clone()).unwrap();
    assert_eq!(serde_json::to_value(codes).unwrap(), fixture["errorCodes"]);
}
