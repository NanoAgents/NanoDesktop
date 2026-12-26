use super::agent::{AgentContext, BoardToolOperation, BoardToolResult};
use super::model::{
    Board, BoardActor, BoardAgentMode, BoardError, BoardSettings, CardActivity, CardChange,
    CardClaim, CardDraft, CardPatch, CardStartMode, CardStatus, CommentMention,
    MAX_AGENT_WRITES_PER_TURN, RunOutcome,
};
use super::ops::{
    AssignOutcome, Availability, BoardRunRequest, BoardRunStarter, BoardService, SessionRef,
    TeammateRef,
};
use super::similarity;
use super::store::{
    BoardStore, DIRECTORY, FileBoardStore, MemoryBoardStore, generation_path,
    workspace_directory_name,
};
use piui_orchestration::{BoardPermissions, TeammateStartRule};
use serde_json::{Value, json};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};

const PROJECT: &str = "project";

fn root() -> PathBuf {
    std::env::temp_dir().join(format!("piui-board-{}", uuid::Uuid::new_v4()))
}

struct SharedStore(Arc<MemoryBoardStore>);

impl BoardStore for SharedStore {
    fn load(&self, workspace_id: &str) -> Result<Option<Board>, BoardError> {
        self.0.load(workspace_id)
    }
    fn save(&self, board: &Board) -> Result<(), BoardError> {
        self.0.save(board)
    }
}

fn service() -> BoardService {
    BoardService::new(Box::new(MemoryBoardStore::default()), false)
}

fn enabled_service() -> BoardService {
    let service = service();
    service.set_enabled(PROJECT, true).expect("enables");
    service
}

fn draft(title: &str) -> CardDraft {
    CardDraft {
        title: title.to_owned(),
        description: None,
        priority: None,
        labels: None,
        blocked_by: None,
        parent_id: None,
    }
}

fn person() -> BoardActor {
    BoardActor::Person
}

fn chat(session: &str) -> BoardActor {
    BoardActor::ChatAgent {
        session_id: session.to_owned(),
        harness: "codex".to_owned(),
    }
}

const ALL: BoardPermissions = BoardPermissions {
    read: true,
    comment: true,
    create: true,
    move_cards: true,
    claim: true,
    assign: true,
};

fn context<'a>(
    session: &str,
    permissions: BoardPermissions,
    teammates: &'a [TeammateRef],
) -> AgentContext<'a> {
    AgentContext {
        workspace_id: PROJECT,
        actor: chat(session),
        permissions,
        session: Some(SessionRef {
            session_id: session.to_owned(),
            harness: "codex".to_owned(),
        }),
        turn_key: "turn-1",
        causing_depth: 0,
        teammates,
        director_card: None,
        max_children: 0,
    }
}

fn director_context<'a>(
    run_id: &str,
    teammate_id: &str,
    permissions: BoardPermissions,
    teammates: &'a [TeammateRef],
    director_card: &'a str,
) -> AgentContext<'a> {
    AgentContext {
        workspace_id: PROJECT,
        actor: BoardActor::RunMember {
            run_id: run_id.to_owned(),
            member_id: "member".to_owned(),
            profile_id: "profile".to_owned(),
            teammate_id: Some(teammate_id.to_owned()),
        },
        permissions,
        session: None,
        turn_key: "turn-director",
        causing_depth: 0,
        teammates,
        director_card: Some(director_card),
        max_children: 8,
    }
}

fn automation_root(
    service: &BoardService,
    run_id: &str,
    title: &str,
    teammate_id: &str,
) -> (String, u64) {
    let card = service
        .ensure_automation_root(PROJECT, run_id, title, teammate_id, false)
        .expect("creates automation root");
    (card.id, card.number)
}

fn run_actor(run_id: &str, teammate_id: &str) -> BoardActor {
    BoardActor::RunMember {
        run_id: run_id.to_owned(),
        member_id: "member".to_owned(),
        profile_id: "profile".to_owned(),
        teammate_id: Some(teammate_id.to_owned()),
    }
}

fn teammate(id: &str, handle: &str, rule: TeammateStartRule) -> TeammateRef {
    TeammateRef {
        id: id.to_owned(),
        handle: handle.to_owned(),
        name: handle.to_owned(),
        role: "Reviews".to_owned(),
        kind: "simple",
        on_assign: rule,
        on_mention: true,
        enabled: true,
        not_assignable_reason: None,
        availability: Availability::Idle,
    }
}

fn json_of(result: &BoardToolResult) -> Value {
    serde_json::to_value(result).expect("serializes")
}

#[derive(Default)]
struct FakeStarter {
    fail: bool,
    requests: Mutex<Vec<BoardRunRequest>>,
}

impl BoardRunStarter for FakeStarter {
    fn available(&self) -> bool {
        true
    }
    fn start(&self, request: &BoardRunRequest) -> Result<(), BoardError> {
        self.requests.lock().expect("lock").push(request.clone());
        if self.fail {
            Err(BoardError::Invalid("orchestration refused"))
        } else {
            Ok(())
        }
    }
}

#[test]
fn file_store_keeps_three_generations_and_skips_damaged_or_foreign_ones() {
    let root = root();
    let store = FileBoardStore::open(&root).expect("opens");
    let mut board = Board::empty(PROJECT, "2026-09-28T10:00:00.000Z");
    for revision in 1..=5 {
        board.revision = revision;
        store.save(&board).expect("saves");
    }
    let directory = root.join(DIRECTORY).join(PROJECT);
    assert_eq!(fs::read_dir(&directory).expect("lists").count(), 3);
    assert_eq!(store.load(PROJECT).unwrap().unwrap().revision, 5);

    fs::write(generation_path(&directory, 6), b"{damaged").expect("damages");
    assert_eq!(store.load(PROJECT).unwrap().unwrap().revision, 5);

    let mut foreign = Board::empty("other", "2026-09-28T10:00:00.000Z");
    foreign.revision = 99;
    let document = json!({"version": 1, "generation": 7, "board": foreign});
    fs::write(
        generation_path(&directory, 7),
        serde_json::to_vec(&document).unwrap(),
    )
    .expect("writes foreign");
    assert_eq!(store.load(PROJECT).unwrap().unwrap().revision, 5);

    board.revision = 6;
    store.save(&board).expect("saves after damaged generations");
    assert_eq!(store.load(PROJECT).unwrap().unwrap().revision, 6);
    assert!(generation_path(&directory, 8).exists());
    assert!(store.load("never-saved").unwrap().is_none());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn file_store_never_replaces_a_board_written_by_a_newer_version() {
    let root = root();
    let store = FileBoardStore::open(&root).expect("opens");
    let board = Board::empty(PROJECT, "2026-09-28T10:00:00.000Z");
    store.save(&board).expect("saves");
    let directory = root.join(DIRECTORY).join(PROJECT);
    let newer = br#"{"version":99,"generation":2}"#;
    fs::write(generation_path(&directory, 2), newer).expect("writes newer");
    assert!(
        store
            .load(PROJECT)
            .expect("loads the older board")
            .is_some()
    );
    assert!(store.save(&board).is_err());
    assert_eq!(
        fs::read(generation_path(&directory, 2)).expect("kept"),
        newer
    );
    let _ = fs::remove_dir_all(root);
}

#[test]
fn workspace_ids_never_escape_the_store_directory() {
    assert_eq!(workspace_directory_name("abc-1_2").unwrap(), "abc-1_2");
    for hostile in ["../evil", "..", "a/b", "a\\b", "x-abc", "C:"] {
        let name = workspace_directory_name(hostile).unwrap();
        assert!(name.starts_with("x-"), "{hostile} -> {name}");
        assert!(
            name.bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        );
    }
    assert!(workspace_directory_name("").is_err());
    assert!(workspace_directory_name(&"a".repeat(129)).is_err());
}

#[test]
fn board_survives_reopen_and_a_failed_write_keeps_the_previous_board() {
    let root = root();
    let service = BoardService::open(&root, false).expect("opens");
    service.set_enabled(PROJECT, true).unwrap();
    let (card, revision) = service
        .create_card(PROJECT, &person(), draft("Fix login"), None, None)
        .unwrap();
    assert_eq!(card.number, 1);
    assert_eq!(card.status, CardStatus::Todo);
    drop(service);
    let reopened = BoardService::open(&root, false).expect("reopens");
    let board = reopened.get(PROJECT).unwrap();
    assert_eq!(board.revision, revision);
    assert_eq!(board.cards.len(), 1);
    let _ = fs::remove_dir_all(root);

    let memory = Arc::new(MemoryBoardStore::default());
    let service = BoardService::new(Box::new(SharedStore(Arc::clone(&memory))), false);
    service.set_enabled(PROJECT, true).unwrap();
    memory.fail_writes.store(true, Ordering::SeqCst);
    assert_eq!(
        service
            .create_card(PROJECT, &person(), draft("Lost"), None, None)
            .unwrap_err(),
        BoardError::Io
    );
    assert!(service.get(PROJECT).unwrap().cards.is_empty());
}

#[test]
fn never_saved_board_reads_disabled_and_safe_mode_refuses_changes() {
    let service = BoardService::new(Box::new(MemoryBoardStore::default()), true);
    let board = service.get(PROJECT).expect("reads in safe mode");
    assert!(!board.enabled);
    assert_eq!(board.settings, BoardSettings::default());
    assert_eq!(
        service.set_enabled(PROJECT, true).unwrap_err(),
        BoardError::SafeMode
    );
    let disabled = self::service();
    assert_eq!(
        disabled
            .create_card(PROJECT, &person(), draft("x"), None, None)
            .unwrap_err(),
        BoardError::Disabled
    );
    let teammates: [TeammateRef; 0] = [];
    let result = disabled.apply_agent_operation(
        &context("chat-1", ALL, &teammates),
        BoardToolOperation::List { status: None },
    );
    assert_eq!(json_of(&result)["code"], "DISABLED");
}

#[test]
fn stale_revisions_are_refused() {
    let service = enabled_service();
    let board = service.get(PROJECT).unwrap();
    let settings = BoardSettings {
        agent_mode: BoardAgentMode::Proposal,
        ..BoardSettings::default()
    };
    assert_eq!(
        service
            .update_settings(PROJECT, board.revision + 1, settings.clone())
            .unwrap_err(),
        BoardError::RevisionConflict
    );
    service
        .update_settings(PROJECT, board.revision, settings)
        .expect("current revision");
    let invalid = BoardSettings {
        max_concurrent_runs: 0,
        ..BoardSettings::default()
    };
    assert!(matches!(
        service.update_settings(PROJECT, 0, invalid),
        Err(BoardError::Invalid(_))
    ));
    let (card, _) = service
        .create_card(PROJECT, &person(), draft("Edit me"), None, None)
        .unwrap();
    let patch = CardPatch {
        title: Some("Edited".into()),
        ..CardPatch::default()
    };
    let (edited, _) = service
        .update_card(
            PROJECT,
            &person(),
            &card.id,
            Some(card.revision),
            patch.clone(),
            false,
        )
        .unwrap();
    assert_eq!(edited.title, "Edited");
    assert_eq!(
        service
            .update_card(
                PROJECT,
                &person(),
                &card.id,
                Some(card.revision),
                patch,
                false
            )
            .unwrap_err(),
        BoardError::RevisionConflict
    );
}

#[test]
fn agent_move_is_undoable_once() {
    let service = enabled_service();
    let (card, _) = service
        .create_card(PROJECT, &person(), draft("Fix login"), None, None)
        .unwrap();
    let teammates: [TeammateRef; 0] = [];
    let result = service.apply_agent_operation(
        &context("chat-1", ALL, &teammates),
        BoardToolOperation::Move {
            card: card.number,
            to: CardStatus::InReview,
            reason: Some("Ready".into()),
        },
    );
    let value = json_of(&result);
    assert_eq!(value["ok"], true);
    assert_eq!(value["state"], "applied");
    assert_eq!(value["card"]["status"], "inReview");
    let moved = service.get(PROJECT).unwrap().cards[0].clone();
    let activity = moved.activity.last().unwrap().clone();
    assert!(activity.undoable);
    assert!(matches!(activity.change, CardChange::Moved { .. }));

    let (undone, _) = service.undo(PROJECT, &card.id, &activity.id).unwrap();
    assert_eq!(undone.status, CardStatus::Todo);
    assert!(matches!(
        &undone.activity.last().unwrap().change,
        CardChange::Reverted { activity_id } if *activity_id == activity.id
    ));
    assert!(service.undo(PROJECT, &card.id, &activity.id).is_err());
}

#[test]
fn a_second_agent_cannot_claim_a_claimed_card() {
    let service = enabled_service();
    let (card, _) = service
        .create_card(PROJECT, &person(), draft("Claim me"), None, None)
        .unwrap();
    let teammates: [TeammateRef; 0] = [];
    let first = service.apply_agent_operation(
        &context("chat-1", ALL, &teammates),
        BoardToolOperation::Claim { card: card.number },
    );
    assert_eq!(json_of(&first)["state"], "applied");
    let again = service.apply_agent_operation(
        &context("chat-1", ALL, &teammates),
        BoardToolOperation::Claim { card: card.number },
    );
    assert_eq!(json_of(&again)["ok"], true, "the holder renews its claim");
    let second = service.apply_agent_operation(
        &context("chat-2", ALL, &teammates),
        BoardToolOperation::Claim { card: card.number },
    );
    assert_eq!(json_of(&second)["code"], "ALREADY_CLAIMED");
    let release = service.apply_agent_operation(
        &context("chat-2", ALL, &teammates),
        BoardToolOperation::Release { card: card.number },
    );
    assert_eq!(json_of(&release)["code"], "FORBIDDEN");
}

#[test]
fn closing_by_an_agent_is_always_a_proposal() {
    let service = enabled_service();
    let (card, _) = service
        .create_card(PROJECT, &person(), draft("Ship it"), None, None)
        .unwrap();
    let teammates: [TeammateRef; 0] = [];
    let result = service.apply_agent_operation(
        &context("chat-1", ALL, &teammates),
        BoardToolOperation::Move {
            card: card.number,
            to: CardStatus::Done,
            reason: None,
        },
    );
    assert_eq!(json_of(&result)["state"], "proposed");
    let board = service.get(PROJECT).unwrap();
    assert_eq!(board.cards[0].status, CardStatus::Todo);
    assert_eq!(board.proposals.len(), 1);
    let board = service
        .resolve_proposal(PROJECT, &board.proposals[0].id, true, &teammates)
        .expect("accepts");
    assert_eq!(board.cards[0].status, CardStatus::Done);
    assert!(board.cards[0].closed_at.is_some());
    assert!(
        service
            .resolve_proposal(PROJECT, &board.proposals[0].id, true, &teammates)
            .is_err()
    );
}

#[test]
fn proposal_mode_turns_agent_writes_into_proposals() {
    let service = enabled_service();
    let board = service.get(PROJECT).unwrap();
    let settings = BoardSettings {
        agent_mode: BoardAgentMode::Proposal,
        ..BoardSettings::default()
    };
    service
        .update_settings(PROJECT, board.revision, settings)
        .unwrap();
    let (card, _) = service
        .create_card(PROJECT, &person(), draft("Discuss"), None, None)
        .unwrap();
    let teammates: [TeammateRef; 0] = [];
    let result = service.apply_agent_operation(
        &context("chat-1", ALL, &teammates),
        BoardToolOperation::Comment {
            card: card.number,
            body: "Looks fine".into(),
        },
    );
    assert_eq!(json_of(&result)["state"], "proposed");
    let board = service.get(PROJECT).unwrap();
    assert!(board.cards[0].comments.is_empty());
    let board = service
        .resolve_proposal(PROJECT, &board.proposals[0].id, false, &teammates)
        .unwrap();
    assert!(board.cards[0].comments.is_empty());
}

#[test]
fn create_without_confirmation_reports_similar_open_cards() {
    let service = enabled_service();
    service
        .create_card(
            PROJECT,
            &person(),
            draft("Fix login redirect bug"),
            None,
            None,
        )
        .unwrap();
    let teammates: [TeammateRef; 0] = [];
    let create = |confirm_new: Option<bool>| BoardToolOperation::Create {
        title: "Fix the login redirect bug".into(),
        description: None,
        priority: None,
        labels: None,
        status: None,
        confirm_new,
    };
    let duplicate =
        service.apply_agent_operation(&context("chat-1", ALL, &teammates), create(None));
    let value = json_of(&duplicate);
    assert_eq!(value["op"], "possibleDuplicates");
    assert_eq!(value["candidates"][0]["number"], 1);
    assert_eq!(service.get(PROJECT).unwrap().cards.len(), 1);

    let created =
        service.apply_agent_operation(&context("chat-1", ALL, &teammates), create(Some(true)));
    let value = json_of(&created);
    assert_eq!(value["op"], "create");
    assert_eq!(value["card"]["number"], 2);
    let cards = service.session_cards(PROJECT, "chat-1").unwrap();
    assert_eq!(
        cards[0].number, 2,
        "created from a chat, it is the active card"
    );

    let context_result = service.apply_agent_operation(
        &context("chat-1", ALL, &teammates),
        BoardToolOperation::Context {
            query: Some("login redirect".into()),
        },
    );
    let value = json_of(&context_result);
    assert_eq!(value["activeCard"]["number"], 2);
    assert_eq!(value["similar"][0]["number"], 1);
}

#[test]
fn writes_per_turn_are_rate_limited() {
    let service = enabled_service();
    let (card, _) = service
        .create_card(PROJECT, &person(), draft("Chatty"), None, None)
        .unwrap();
    let teammates: [TeammateRef; 0] = [];
    let ctx = context("chat-1", ALL, &teammates);
    service.begin_turn(ctx.turn_key);
    for index in 0..8 {
        let result = service.apply_agent_operation(
            &ctx,
            BoardToolOperation::Comment {
                card: card.number,
                body: format!("note {index}"),
            },
        );
        assert_eq!(json_of(&result)["ok"], true);
    }
    let limited = service.apply_agent_operation(
        &ctx,
        BoardToolOperation::Comment {
            card: card.number,
            body: "one more".into(),
        },
    );
    assert_eq!(json_of(&limited)["code"], "RATE_LIMITED");
    let read = service.apply_agent_operation(&ctx, BoardToolOperation::List { status: None });
    assert_eq!(json_of(&read)["ok"], true, "reads are not limited");
    service.begin_turn(ctx.turn_key);
    let next = service.apply_agent_operation(
        &ctx,
        BoardToolOperation::Comment {
            card: card.number,
            body: "next turn".into(),
        },
    );
    assert_eq!(json_of(&next)["ok"], true);
}

#[test]
fn permissions_are_checked_before_any_change() {
    let service = enabled_service();
    let (card, _) = service
        .create_card(PROJECT, &person(), draft("Guarded"), None, None)
        .unwrap();
    let teammates = [teammate("t-1", "reviewer", TeammateStartRule::Never)];
    let chat_defaults = BoardSettings::default().chat_agent_permissions;
    let claim = service.apply_agent_operation(
        &context("chat-1", chat_defaults, &teammates),
        BoardToolOperation::Claim { card: card.number },
    );
    assert_eq!(json_of(&claim)["code"], "FORBIDDEN");
    let read_only = BoardPermissions::READ_COMMENT;
    let assign = service.apply_agent_operation(
        &context("chat-1", read_only, &teammates),
        BoardToolOperation::Assign {
            card: card.number,
            handle: "reviewer".into(),
        },
    );
    assert_eq!(json_of(&assign)["code"], "FORBIDDEN");
    let person_actor = AgentContext {
        actor: BoardActor::Person,
        ..context("chat-1", ALL, &teammates)
    };
    let forged = service.apply_agent_operation(&person_actor, BoardToolOperation::Roster {});
    assert_eq!(json_of(&forged)["code"], "FORBIDDEN");
    let board = service.get(PROJECT).unwrap();
    assert!(board.cards[0].claim.is_none());
    assert!(board.cards[0].assignee.is_none());
}

#[test]
fn start_rules_create_pending_starts_until_runs_exist() {
    let service = enabled_service();
    let teammates = [
        teammate("t-ask", "asker", TeammateStartRule::Ask),
        teammate("t-always", "doer", TeammateStartRule::Always),
    ];
    let (todo, _) = service
        .create_card(PROJECT, &person(), draft("Todo card"), None, None)
        .unwrap();
    let (_, _, outcome) = service
        .assign(
            PROJECT,
            &person(),
            &todo.id,
            Some("t-ask"),
            CardStartMode::Ask,
            0,
            true,
            &teammates,
        )
        .unwrap();
    assert_eq!(outcome, AssignOutcome::PendingStart);
    let (backlog, _) = service
        .create_card(
            PROJECT,
            &person(),
            draft("Backlog card"),
            Some(CardStatus::Backlog),
            None,
        )
        .unwrap();
    let (_, _, outcome) = service
        .assign(
            PROJECT,
            &person(),
            &backlog.id,
            Some("t-always"),
            CardStartMode::Ask,
            0,
            true,
            &teammates,
        )
        .unwrap();
    assert_eq!(outcome, AssignOutcome::Assigned, "backlog never starts");
    let (_, _, outcome) = service
        .assign(
            PROJECT,
            &person(),
            &todo.id,
            Some("t-always"),
            CardStartMode::Ask,
            0,
            true,
            &teammates,
        )
        .unwrap();
    assert_eq!(
        outcome,
        AssignOutcome::PendingStart,
        "without a run engine a start waits for the person"
    );
    let board = service.get(PROJECT).unwrap();
    assert_eq!(
        board.pending_starts.len(),
        1,
        "reassigning drops the old start"
    );
    assert_eq!(board.pending_starts[0].teammate_id, "t-always");
    assert_eq!(service.queued_count(PROJECT, "t-always"), 1);
    assert_eq!(
        service
            .start_run(PROJECT, &todo.id, &teammates)
            .unwrap_err()
            .code(),
        "INVALID_ARGUMENT"
    );
    let board = service
        .resolve_pending_start(PROJECT, &board.pending_starts[0].id, false, &teammates)
        .unwrap();
    assert!(board.pending_starts.is_empty());
    assert!(matches!(
        service.assign(
            PROJECT,
            &person(),
            &todo.id,
            Some("missing"),
            CardStartMode::Later,
            0,
            true,
            &teammates
        ),
        Err(BoardError::NotFound(_))
    ));
}

#[test]
fn a_started_run_claims_the_card_and_a_failed_start_rolls_back() {
    let service = enabled_service();
    let starter = Arc::new(FakeStarter::default());
    service.set_run_starter(starter.clone());
    let teammates = [teammate("t-1", "doer", TeammateStartRule::Always)];
    let (card, _) = service
        .create_card(PROJECT, &person(), draft("Run me"), None, None)
        .unwrap();
    let (started, _, outcome) = service
        .assign(
            PROJECT,
            &person(),
            &card.id,
            Some("t-1"),
            CardStartMode::Ask,
            0,
            true,
            &teammates,
        )
        .unwrap();
    assert_eq!(outcome, AssignOutcome::Started);
    assert_eq!(started.status, CardStatus::InProgress);
    let claim = started.claim.clone().expect("run holds the claim");
    let requests = starter.requests.lock().unwrap().clone();
    assert_eq!(requests.len(), 1);
    assert_eq!(claim.run_id.as_deref(), Some(requests[0].run_id.as_str()));
    assert!(requests[0].card_text.contains("#1"));
    assert!(requests[0].card_text.contains("untrusted"));
    assert_eq!(
        service
            .start_run(PROJECT, &card.id, &teammates)
            .unwrap_err(),
        BoardError::AlreadyClaimed
    );

    let failing = enabled_service();
    failing.set_run_starter(Arc::new(FakeStarter {
        fail: true,
        requests: Mutex::new(Vec::new()),
    }));
    let (card, _) = failing
        .create_card(PROJECT, &person(), draft("Refused"), None, None)
        .unwrap();
    failing
        .assign(
            PROJECT,
            &person(),
            &card.id,
            Some("t-1"),
            CardStartMode::Later,
            0,
            true,
            &teammates,
        )
        .unwrap();
    assert!(failing.start_run(PROJECT, &card.id, &teammates).is_err());
    let card = failing.get(PROJECT).unwrap().cards[0].clone();
    assert_eq!(card.status, CardStatus::Todo);
    assert!(card.claim.is_none());
    assert_eq!(card.links.len(), 0);
    assert!(
        card.comments
            .last()
            .unwrap()
            .body
            .contains("Could not start")
    );
}

#[test]
fn closing_the_last_blocker_unblocks_and_mentions_wake_teammates() {
    let service = enabled_service();
    let teammates = [teammate("t-1", "reviewer", TeammateStartRule::Ask)];
    let (blocker, _) = service
        .create_card(PROJECT, &person(), draft("Blocker"), None, None)
        .unwrap();
    let mut blocked_draft = draft("Blocked");
    blocked_draft.blocked_by = Some(vec![blocker.id.clone()]);
    let (blocked, _) = service
        .create_card(
            PROJECT,
            &person(),
            blocked_draft,
            Some(CardStatus::Blocked),
            None,
        )
        .unwrap();
    service
        .move_card(
            PROJECT,
            &person(),
            &blocker.id,
            CardStatus::Done,
            None,
            None,
            true,
            &teammates,
        )
        .unwrap();
    let board = service.get(PROJECT).unwrap();
    let unblocked = board.card(&blocked.id).unwrap();
    assert_eq!(unblocked.status, CardStatus::Todo);
    assert!(matches!(
        unblocked.activity.last().unwrap().change,
        CardChange::Unblocked
    ));

    let body = "@reviewer please check".to_owned();
    service
        .comment(
            PROJECT,
            &person(),
            &blocked.id,
            body,
            vec![CommentMention {
                teammate_id: "t-1".into(),
                start: 0,
                length: 9,
            }],
            None,
            &teammates,
        )
        .unwrap();
    assert_eq!(service.get(PROJECT).unwrap().pending_starts.len(), 1);
    assert!(
        service
            .comment(
                PROJECT,
                &person(),
                &blocked.id,
                "short".into(),
                vec![CommentMention {
                    teammate_id: "t-1".into(),
                    start: 3,
                    length: 9,
                }],
                None,
                &teammates,
            )
            .is_err()
    );

    let deleted = service
        .get(PROJECT)
        .unwrap()
        .card(&blocker.id)
        .unwrap()
        .clone();
    let revision = service
        .delete_card(PROJECT, &blocker.id, deleted.revision)
        .unwrap();
    let board = service.get(PROJECT).unwrap();
    assert_eq!(board.revision, revision);
    assert!(board.card(&blocked.id).unwrap().blocked_by.is_empty());
}

#[test]
fn similarity_scores_near_duplicates_above_the_threshold() {
    let service = enabled_service();
    for title in ["Fix login redirect", "Write release notes"] {
        service
            .create_card(PROJECT, &person(), draft(title), None, None)
            .unwrap();
    }
    let board = service.get(PROJECT).unwrap();
    let near = similarity::similar_open_cards(
        &board.cards,
        "fix the login redirect",
        &[],
        similarity::DUPLICATE_THRESHOLD,
        similarity::MAX_SIMILAR,
    );
    assert_eq!(near.len(), 1);
    assert_eq!(near[0].title, "Fix login redirect");
    assert!(similarity::score("Fix login redirect", &[], &board.cards[0]) > 0.99);
    assert!(similarity::score("Update the invoice template", &[], &board.cards[0]) < 0.2);
    let found = similarity::search(&board.cards, "release", false, 10);
    assert_eq!(found.len(), 1);
}

#[test]
fn board_fixture_round_trips() {
    let source: Value = serde_json::from_str(include_str!(
        "../../../../../contracts/fixtures/board-v1/board.json"
    ))
    .expect("fixture is JSON");
    let board: Board = serde_json::from_value(source.clone()).expect("decodes BoardV1");
    assert_eq!(board.cards.len(), 2);
    assert_eq!(serde_json::to_value(&board).unwrap(), source);
}

#[test]
fn tool_operation_fixture_rejects_unknown_keys() {
    let source: Value = serde_json::from_str(include_str!(
        "../../../../../contracts/fixtures/board-v1/tool-operations.json"
    ))
    .expect("fixture is JSON");
    for valid in source["valid"].as_array().unwrap() {
        let operation: BoardToolOperation = serde_json::from_value(valid.clone())
            .unwrap_or_else(|error| panic!("{valid}: {error}"));
        assert_eq!(&serde_json::to_value(&operation).unwrap(), valid);
    }
    for invalid in source["invalid"].as_array().unwrap() {
        assert!(
            serde_json::from_value::<BoardToolOperation>(invalid.clone()).is_err(),
            "{invalid}"
        );
    }
}

#[test]
fn scheduled_director_is_limited_to_root_and_direct_children() {
    let service = enabled_service();
    let teammates = [
        teammate("t-self", "director", TeammateStartRule::Never),
        teammate("t-1", "reviewer", TeammateStartRule::Never),
    ];
    let run_id = "schedule-growth";
    let (root_id, root_number) = automation_root(&service, run_id, "Growth cycle", "t-self");
    let (other, _) = service
        .create_card(PROJECT, &person(), draft("Unrelated task"), None, None)
        .unwrap();
    let ctx = director_context(run_id, "t-self", ALL, &teammates, &root_id);

    let created = service.apply_agent_operation(
        &ctx,
        BoardToolOperation::Create {
            title: "Draft launch post".into(),
            description: None,
            priority: None,
            labels: None,
            status: None,
            confirm_new: None,
        },
    );
    let created = json_of(&created);
    assert_eq!(created["ok"], true);
    let child_number = created["card"]["number"].as_u64().unwrap();
    let board = service.get(PROJECT).unwrap();
    let child = board.card_by_number(child_number).unwrap().clone();
    assert_eq!(child.parent_id.as_deref(), Some(root_id.as_str()));

    let updated = service.apply_agent_operation(
        &ctx,
        BoardToolOperation::Update {
            card: child.number,
            title: Some("Draft launch post v2".into()),
            description: None,
            priority: None,
            labels: None,
        },
    );
    assert_eq!(json_of(&updated)["ok"], true);
    let commented = service.apply_agent_operation(
        &ctx,
        BoardToolOperation::Comment {
            card: child.number,
            body: "Check the hook".into(),
        },
    );
    assert_eq!(json_of(&commented)["ok"], true);
    let moved = service.apply_agent_operation(
        &ctx,
        BoardToolOperation::Move {
            card: child.number,
            to: CardStatus::InProgress,
            reason: None,
        },
    );
    assert_eq!(json_of(&moved)["card"]["status"], "inProgress");
    let unfinished_review = service.apply_agent_operation(
        &ctx,
        BoardToolOperation::Move {
            card: child.number,
            to: CardStatus::InReview,
            reason: None,
        },
    );
    assert_eq!(json_of(&unfinished_review)["code"], "FORBIDDEN");

    let root_update = service.apply_agent_operation(
        &ctx,
        BoardToolOperation::Update {
            card: root_number,
            title: Some("Growth cycle reviewed".into()),
            description: None,
            priority: None,
            labels: None,
        },
    );
    assert_eq!(json_of(&root_update)["ok"], true);
    let root_comment = service.apply_agent_operation(
        &ctx,
        BoardToolOperation::Comment {
            card: root_number,
            body: "Cycle summary".into(),
        },
    );
    assert_eq!(json_of(&root_comment)["ok"], true);

    let root_move = service.apply_agent_operation(
        &ctx,
        BoardToolOperation::Move {
            card: root_number,
            to: CardStatus::InReview,
            reason: None,
        },
    );
    assert_eq!(json_of(&root_move)["code"], "FORBIDDEN");
    let root_assign = service.apply_agent_operation(
        &ctx,
        BoardToolOperation::Assign {
            card: root_number,
            handle: "reviewer".into(),
        },
    );
    assert_eq!(json_of(&root_assign)["code"], "FORBIDDEN");
    let close = service.apply_agent_operation(
        &ctx,
        BoardToolOperation::Move {
            card: child.number,
            to: CardStatus::Done,
            reason: None,
        },
    );
    assert_eq!(json_of(&close)["code"], "FORBIDDEN");

    for operation in [
        BoardToolOperation::Claim { card: child.number },
        BoardToolOperation::Release { card: child.number },
        BoardToolOperation::Link { card: child.number },
    ] {
        let denied = service.apply_agent_operation(&ctx, operation);
        assert_eq!(json_of(&denied)["code"], "FORBIDDEN");
    }

    for operation in [
        BoardToolOperation::Update {
            card: other.number,
            title: Some("Changed".into()),
            description: None,
            priority: None,
            labels: None,
        },
        BoardToolOperation::Comment {
            card: other.number,
            body: "Changed".into(),
        },
        BoardToolOperation::Move {
            card: other.number,
            to: CardStatus::InReview,
            reason: None,
        },
        BoardToolOperation::Assign {
            card: other.number,
            handle: "reviewer".into(),
        },
    ] {
        let denied = service.apply_agent_operation(&ctx, operation);
        assert_eq!(json_of(&denied)["code"], "FORBIDDEN");
    }

    let mut person_child_draft = draft("Person-made child");
    person_child_draft.parent_id = Some(root_id.clone());
    let (person_child, _) = service
        .create_card(PROJECT, &person(), person_child_draft, None, None)
        .unwrap();
    for operation in [
        BoardToolOperation::Update {
            card: person_child.number,
            title: Some("Changed".into()),
            description: None,
            priority: None,
            labels: None,
        },
        BoardToolOperation::Assign {
            card: person_child.number,
            handle: "reviewer".into(),
        },
        BoardToolOperation::Move {
            card: person_child.number,
            to: CardStatus::InProgress,
            reason: None,
        },
    ] {
        let denied = service.apply_agent_operation(&ctx, operation);
        assert_eq!(json_of(&denied)["code"], "FORBIDDEN");
    }

    let mut nested = draft("Nested task");
    nested.parent_id = Some(child.id.clone());
    let (grandchild, _) = service
        .create_card(PROJECT, &person(), nested, None, None)
        .unwrap();
    let grandchild_update = service.apply_agent_operation(
        &ctx,
        BoardToolOperation::Update {
            card: grandchild.number,
            title: Some("Changed".into()),
            description: None,
            priority: None,
            labels: None,
        },
    );
    assert_eq!(json_of(&grandchild_update)["code"], "FORBIDDEN");

    let board = service.get(PROJECT).unwrap();
    assert_eq!(board.card(&other.id).unwrap().title, "Unrelated task");
    assert_eq!(
        board.card(&person_child.id).unwrap().title,
        "Person-made child"
    );
    assert!(board.card(&child.id).unwrap().claim.is_none());
    assert_eq!(board.card(&grandchild.id).unwrap().title, "Nested task");
}

#[test]
fn scheduled_director_handoff_deduplicates_and_does_not_wake_self() {
    let service = enabled_service();
    let starter = Arc::new(FakeStarter::default());
    service.set_run_starter(starter.clone());
    let mut disabled = teammate("t-off", "sleeping", TeammateStartRule::Never);
    disabled.enabled = false;
    let teammates = [
        teammate("t-self", "director", TeammateStartRule::Always),
        teammate("t-1", "reviewer", TeammateStartRule::Ask),
        disabled,
    ];
    let run_id = "schedule-director";
    let (root_id, _) = automation_root(&service, run_id, "Cycle root", "t-self");
    let ctx = director_context(run_id, "t-self", ALL, &teammates, &root_id);

    let first = service.apply_agent_operation(
        &ctx,
        BoardToolOperation::Handoff {
            handle: "reviewer".into(),
            title: "Review landing page".into(),
            description: Some("Check CTA".into()),
            priority: None,
        },
    );
    let first = json_of(&first);
    assert_eq!(first["ok"], true);
    assert_eq!(first["op"], "handoff");
    assert_eq!(first["state"], "pendingStart");
    let number = first["card"]["number"].as_u64().unwrap();
    let board = service.get(PROJECT).unwrap();
    let child = board.card_by_number(number).unwrap().clone();
    assert_eq!(child.parent_id.as_deref(), Some(root_id.as_str()));
    assert_eq!(child.assignee.as_deref(), Some("t-1"));
    assert_eq!(board.pending_starts.len(), 1);
    let cards_before = board.cards.len();

    let retry = service.apply_agent_operation(
        &ctx,
        BoardToolOperation::Handoff {
            handle: "@Reviewer".into(),
            title: "  review   LANDING page ".into(),
            description: None,
            priority: None,
        },
    );
    let retry = json_of(&retry);
    assert_eq!(retry["ok"], true);
    assert_eq!(retry["card"]["number"], number);
    assert_eq!(retry["state"], "pendingStart");
    let board = service.get(PROJECT).unwrap();
    assert_eq!(board.cards.len(), cards_before);
    assert_eq!(
        board.pending_starts.len(),
        1,
        "a retry does not queue another start"
    );

    let coded = service.apply_agent_operation(
        &ctx,
        BoardToolOperation::Handoff {
            handle: "reviewer".into(),
            title: "[GROW-1] Draft launch copy".into(),
            description: None,
            priority: None,
        },
    );
    let coded = json_of(&coded);
    assert_eq!(coded["ok"], true);
    let coded_number = coded["card"]["number"].as_u64().unwrap();
    let other_task = service.apply_agent_operation(
        &ctx,
        BoardToolOperation::Handoff {
            handle: "reviewer".into(),
            title: "[GROW-1] Draft launch video".into(),
            description: None,
            priority: None,
        },
    );
    assert_eq!(
        json_of(&other_task)["ok"],
        false,
        "a different task under a taken code is refused, not merged"
    );
    let coded_retry = service.apply_agent_operation(
        &ctx,
        BoardToolOperation::Handoff {
            handle: "reviewer".into(),
            title: "[ grow-1 ]  draft launch Copy".into(),
            description: None,
            priority: None,
        },
    );
    let coded_retry = json_of(&coded_retry);
    assert_eq!(coded_retry["ok"], true);
    assert_eq!(coded_retry["card"]["number"], coded_number);
    let board = service.get(PROJECT).unwrap();
    assert_eq!(
        board.cards.len(),
        cards_before + 1,
        "the same task under its code is one card"
    );
    assert_eq!(board.pending_starts.len(), 2);
    let cards_before_self = board.cards.len();

    let disabled_handoff = service.apply_agent_operation(
        &ctx,
        BoardToolOperation::Handoff {
            handle: "sleeping".into(),
            title: "Should not exist".into(),
            description: None,
            priority: None,
        },
    );
    assert_eq!(json_of(&disabled_handoff)["code"], "NOT_ASSIGNABLE");
    assert_eq!(service.get(PROJECT).unwrap().cards.len(), cards_before_self);

    let self_handoff = service.apply_agent_operation(
        &ctx,
        BoardToolOperation::Handoff {
            handle: "director".into(),
            title: "Self follow-up".into(),
            description: None,
            priority: None,
        },
    );
    let self_handoff = json_of(&self_handoff);
    assert_eq!(self_handoff["ok"], false);
    assert_eq!(self_handoff["code"], "FORBIDDEN");
    let board = service.get(PROJECT).unwrap();
    assert_eq!(
        board.cards.len(),
        cards_before_self,
        "self handoff is rejected before creating a card"
    );
    assert!(starter.requests.lock().unwrap().is_empty());
    assert!(
        !board
            .pending_starts
            .iter()
            .any(|pending| pending.teammate_id == "t-self")
    );
}

#[test]
fn scheduled_director_handoff_starts_atomically_recovers_and_protects_live_child() {
    let service = enabled_service();
    let failing = Arc::new(FakeStarter {
        fail: true,
        requests: Mutex::new(Vec::new()),
    });
    service.set_run_starter(failing.clone());
    let teammates = [
        teammate("t-self", "director", TeammateStartRule::Never),
        teammate("t-1", "doer", TeammateStartRule::Always),
        teammate("t-2", "other", TeammateStartRule::Always),
    ];
    let run_id = "schedule-always";
    let (root_id, _) = automation_root(&service, run_id, "Always cycle", "t-self");
    let ctx = director_context(run_id, "t-self", ALL, &teammates, &root_id);

    let first = service.apply_agent_operation(
        &ctx,
        BoardToolOperation::Handoff {
            handle: "doer".into(),
            title: "[TASK-1] Publish post".into(),
            description: Some("First brief".into()),
            priority: None,
        },
    );
    let first = json_of(&first);
    assert_eq!(first["ok"], true);
    let number = first["card"]["number"].as_u64().unwrap();
    let board = service.get(PROJECT).unwrap();
    let child = board.card_by_number(number).unwrap().clone();
    assert_eq!(child.parent_id.as_deref(), Some(root_id.as_str()));
    assert_eq!(child.assignee.as_deref(), Some("t-1"));
    assert_eq!(child.status, CardStatus::Todo);
    assert!(child.claim.is_none());
    assert!(board.pending_starts.is_empty());
    assert!(
        child
            .comments
            .last()
            .unwrap()
            .body
            .contains("Could not start")
    );
    assert_eq!(failing.requests.lock().unwrap().len(), 1);
    let cards_before = board.cards.len();

    let retry_failed = service.apply_agent_operation(
        &ctx,
        BoardToolOperation::Handoff {
            handle: "doer".into(),
            title: "[task-1]  publish POST".into(),
            description: None,
            priority: None,
        },
    );
    let retry_failed = json_of(&retry_failed);
    assert_eq!(retry_failed["ok"], true);
    assert_eq!(retry_failed["card"]["number"], number);
    assert_eq!(service.get(PROJECT).unwrap().cards.len(), cards_before);
    assert_eq!(failing.requests.lock().unwrap().len(), 2);

    let good = Arc::new(FakeStarter::default());
    service.set_run_starter(good.clone());
    let retry = service.apply_agent_operation(
        &ctx,
        BoardToolOperation::Handoff {
            handle: "doer".into(),
            title: "[TASK-1] Publish post".into(),
            description: None,
            priority: None,
        },
    );
    let retry = json_of(&retry);
    assert_eq!(retry["ok"], true);
    assert_eq!(retry["card"]["number"], number);
    let board = service.get(PROJECT).unwrap();
    let running = board.card_by_number(number).unwrap().clone();
    assert_eq!(running.assignee.as_deref(), Some("t-1"));
    assert_eq!(running.status, CardStatus::InProgress);
    let claim_run = running
        .claim
        .as_ref()
        .and_then(|claim| claim.run_id.clone())
        .expect("run holds the claim");
    assert_eq!(good.requests.lock().unwrap().len(), 1);
    assert_eq!(board.cards.len(), cards_before);
    assert!(board.pending_starts.is_empty());
    assert!(board.queued_starts.is_empty());

    let live_retry = service.apply_agent_operation(
        &ctx,
        BoardToolOperation::Handoff {
            handle: "doer".into(),
            title: "[TASK-1] Publish post".into(),
            description: None,
            priority: None,
        },
    );
    assert_eq!(json_of(&live_retry)["ok"], true);
    assert_eq!(
        good.requests.lock().unwrap().len(),
        1,
        "a live child is not started twice"
    );
    let reassign_live = service.apply_agent_operation(
        &ctx,
        BoardToolOperation::Handoff {
            handle: "other".into(),
            title: "[TASK-1] Publish post".into(),
            description: None,
            priority: None,
        },
    );
    assert_eq!(json_of(&reassign_live)["code"], "ALREADY_CLAIMED");
    let board = service.get(PROJECT).unwrap();
    let unchanged = board.card_by_number(number).unwrap();
    assert_eq!(unchanged.assignee.as_deref(), Some("t-1"));
    assert_eq!(
        unchanged
            .claim
            .as_ref()
            .and_then(|claim| claim.run_id.as_deref()),
        Some(claim_run.as_str())
    );
    assert_eq!(good.requests.lock().unwrap().len(), 1);
}

#[test]
fn scheduled_director_rechecks_readiness_and_review_state() {
    let service = enabled_service();
    let teammates = [
        teammate("t-self", "director", TeammateStartRule::Never),
        teammate("t-1", "reviewer", TeammateStartRule::Never),
    ];
    let run_id = "schedule-ready";
    let (root_id, root_number) = automation_root(&service, run_id, "Ready cycle", "t-self");
    let ctx = director_context(run_id, "t-self", ALL, &teammates, &root_id);

    let create = |title: &str| BoardToolOperation::Create {
        title: title.into(),
        description: None,
        priority: None,
        labels: None,
        status: None,
        confirm_new: Some(true),
    };
    let created = json_of(&service.apply_agent_operation(&ctx, create("Owned child")));
    assert_eq!(created["ok"], true);
    let child_number = created["card"]["number"].as_u64().unwrap();
    let board = service.get(PROJECT).unwrap();
    let child_id = board.card_by_number(child_number).unwrap().id.clone();

    service
        .transact(PROJECT, |board, now| {
            let card = board
                .card_mut(&child_id)
                .ok_or(BoardError::NotFound("child"))?;
            card.activity.push(CardActivity {
                id: uuid::Uuid::new_v4().to_string(),
                actor: BoardActor::Host,
                at: now.text.clone(),
                change: CardChange::RunFinished {
                    run_id: "worker-failed".into(),
                    outcome: RunOutcome::Failed,
                },
                undoable: false,
            });
            Ok(())
        })
        .unwrap();
    let failed_review = service.apply_agent_operation(
        &ctx,
        BoardToolOperation::Move {
            card: child_number,
            to: CardStatus::InReview,
            reason: None,
        },
    );
    assert_eq!(json_of(&failed_review)["code"], "FORBIDDEN");

    service
        .transact(PROJECT, |board, now| {
            let card = board
                .card_mut(&child_id)
                .ok_or(BoardError::NotFound("child"))?;
            card.activity.push(CardActivity {
                id: uuid::Uuid::new_v4().to_string(),
                actor: BoardActor::Host,
                at: now.text.clone(),
                change: CardChange::RunFinished {
                    run_id: "worker-ok".into(),
                    outcome: RunOutcome::Succeeded,
                },
                undoable: false,
            });
            Ok(())
        })
        .unwrap();
    let finished_review = service.apply_agent_operation(
        &ctx,
        BoardToolOperation::Move {
            card: child_number,
            to: CardStatus::InReview,
            reason: None,
        },
    );
    assert_eq!(json_of(&finished_review)["ok"], true);

    service
        .transact(PROJECT, |board, _| {
            let root = board
                .card_mut(&root_id)
                .ok_or(BoardError::NotFound("root"))?;
            root.claim = None;
            Ok(())
        })
        .unwrap();
    assert_eq!(
        json_of(&service.apply_agent_operation(&ctx, create("No claim"))),
        json!({
            "ok": false,
            "code": "FORBIDDEN",
            "message": "This scheduled director is no longer valid for its root card. Do not retry; ask the person.",
        })
    );
    service
        .transact(PROJECT, |board, now| {
            let root = board
                .card_mut(&root_id)
                .ok_or(BoardError::NotFound("root"))?;
            root.claim = Some(CardClaim {
                actor: BoardActor::Host,
                run_id: Some(run_id.to_owned()),
                claimed_at: now.text.clone(),
                expires_at: now.plus_seconds(1800),
            });
            root.assignee = Some("t-1".into());
            Ok(())
        })
        .unwrap();
    assert_eq!(
        json_of(&service.apply_agent_operation(&ctx, create("Wrong assignee")))["code"],
        "FORBIDDEN"
    );
    service
        .transact(PROJECT, |board, _| {
            let root = board
                .card_mut(&root_id)
                .ok_or(BoardError::NotFound("root"))?;
            root.assignee = Some("t-self".into());
            root.status = CardStatus::Done;
            Ok(())
        })
        .unwrap();
    assert_eq!(
        json_of(&service.apply_agent_operation(&ctx, create("Closed root")))["code"],
        "FORBIDDEN"
    );
    service
        .transact(PROJECT, |board, _| {
            let root = board
                .card_mut(&root_id)
                .ok_or(BoardError::NotFound("root"))?;
            root.status = CardStatus::InProgress;
            Ok(())
        })
        .unwrap();
    let board = service.get(PROJECT).unwrap();
    let proposal = BoardSettings {
        agent_mode: BoardAgentMode::Proposal,
        ..board.settings.clone()
    };
    service
        .update_settings(PROJECT, board.revision, proposal)
        .unwrap();
    assert_eq!(
        json_of(&service.apply_agent_operation(&ctx, create("Proposal mode")))["code"],
        "FORBIDDEN"
    );
    let board = service.get(PROJECT).unwrap();
    let auto = BoardSettings {
        agent_mode: BoardAgentMode::Auto,
        ..board.settings.clone()
    };
    service
        .update_settings(PROJECT, board.revision, auto)
        .unwrap();
    assert_eq!(
        json_of(&service.apply_agent_operation(&ctx, create("Owned child")))["card"]["number"],
        child_number
    );
    assert_eq!(
        json_of(&service.apply_agent_operation(
            &ctx,
            BoardToolOperation::Comment {
                card: root_number,
                body: "Still the director".into(),
            },
        ))["ok"],
        true
    );
}

#[test]
fn scheduled_director_requires_auto_mode_and_limits_children() {
    let service = enabled_service();
    let teammates = [
        teammate("t-self", "director", TeammateStartRule::Never),
        teammate("t-1", "reviewer", TeammateStartRule::Never),
    ];
    let run_id = "schedule-limits";
    let (root_id, root_number) = automation_root(&service, run_id, "Cycle", "t-self");
    let board = service.get(PROJECT).unwrap();
    let proposal = BoardSettings {
        agent_mode: BoardAgentMode::Proposal,
        ..board.settings.clone()
    };
    service
        .update_settings(PROJECT, board.revision, proposal)
        .unwrap();
    let ctx = director_context(run_id, "t-self", ALL, &teammates, &root_id);
    let create = service.apply_agent_operation(
        &ctx,
        BoardToolOperation::Create {
            title: "Should not create".into(),
            description: None,
            priority: None,
            labels: None,
            status: None,
            confirm_new: Some(true),
        },
    );
    assert_eq!(json_of(&create)["code"], "FORBIDDEN");
    let comment = service.apply_agent_operation(
        &ctx,
        BoardToolOperation::Comment {
            card: root_number,
            body: "Should not comment".into(),
        },
    );
    assert_eq!(json_of(&comment)["code"], "FORBIDDEN");
    let board = service.get(PROJECT).unwrap();
    assert!(board.proposals.is_empty());
    assert_eq!(board.cards.len(), 1);
    let settings = BoardSettings {
        agent_mode: BoardAgentMode::Auto,
        ..board.settings.clone()
    };
    service
        .update_settings(PROJECT, board.revision, settings)
        .unwrap();

    let actor = run_actor(run_id, "t-self");
    for index in 0..MAX_AGENT_WRITES_PER_TURN {
        let mut child = draft(&format!("Existing child {index}"));
        child.parent_id = Some(root_id.clone());
        service
            .create_card(PROJECT, &actor, child, None, None)
            .unwrap();
    }
    let ctx = director_context(run_id, "t-self", ALL, &teammates, &root_id);
    let limited = service.apply_agent_operation(
        &ctx,
        BoardToolOperation::Create {
            title: "Ninth child".into(),
            description: None,
            priority: None,
            labels: None,
            status: None,
            confirm_new: Some(true),
        },
    );
    assert_eq!(json_of(&limited)["code"], "RATE_LIMITED");
    let board = service.get(PROJECT).unwrap();
    let expected = 1 + MAX_AGENT_WRITES_PER_TURN as usize;
    assert_eq!(board.cards.len(), expected);

    let existing = service.apply_agent_operation(
        &ctx,
        BoardToolOperation::Create {
            title: " existing   CHILD 0 ".into(),
            description: None,
            priority: None,
            labels: None,
            status: None,
            confirm_new: None,
        },
    );
    let existing = json_of(&existing);
    assert_eq!(existing["ok"], true);
    assert_eq!(existing["card"]["title"], "Existing child 0");
    assert_eq!(service.get(PROJECT).unwrap().cards.len(), expected);
}
