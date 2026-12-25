use super::*;
use crate::session_tools_test_support::{Fixture, block_on, init_repository};
use crate::workspace_api::{WorkspaceLaunchRequest, WorkspaceRuntimeHandle};
use piui_index::TrustState;
use piui_runtime::workspace_runtime::{
    HarnessKind, NativeRuntime, NativeRuntimeConfig, PermissionMode,
};
use std::sync::{Arc, Mutex};

/// `die` loses its process mid-turn. `limit:<ms>` meets a usage limit that resets after that time (`limit:`
/// alone does not say when); any other message is answered.
const AGENT: &str = r#"
    let status = 'idle';
    const blocks = [];
    const native = {supported:true,enforcement:'native'};
    const unsupported = {supported:false,enforcement:'unsupported'};
    const setStatus = (next) => { status = next; emit({type:'status',status:next}); };
    const put = (block) => { blocks.push({id:`b${blocks.length}`,...block}); emit({type:'block',block:blocks.at(-1)}); };
    return {
      snapshot() {
        return {nativeId:'limited',materialized:true,title:'Step',status,blocks,approvals:[],
          capabilities:{prompt:native,resume:native,models:native,approvals:native,instructions:unsupported,toolPolicy:native,nativeSubagents:unsupported},models:[]};
      },
      prompt({ text }) {
        put({kind:'user',label:'You',status:'complete',text});
        setStatus('running');
        if (text.includes('die')) { setTimeout(() => setStatus('failed'), 50); return {accepted:true}; }
        const limit = /limit:(\d*)/.exec(text);
        if (limit) {
          const resets = limit[1] ? ` It resets at ${new Date(Date.now() + Number(limit[1])).toISOString()}.` : '';
          put({kind:'custom',label:'Usage limit',status:'failed',text:`A usage limit was reached.${resets}`});
          emit({type:'error',message:'A usage limit was reached.'});
        } else put({kind:'assistant',label:'Agent',status:'complete',text:'Done'});
        emit({type:'turnCompleted',outcome:limit ? 'failed' : 'succeeded'});
        setStatus('idle');
        return {accepted:true};
      },
      dispose() { return null; },
    };
"#;

struct Step {
    fixture: Fixture,
    workspace_id: String,
    execution: ActiveExecution,
    turns: watch::Receiver<TurnState>,
}

impl Step {
    async fn start(label: &str, task: &str) -> Self {
        let fixture = Fixture::new(label, false);
        let path = fixture.root.join("project");
        init_repository(&path);
        let workspace_id = fixture.project(&path, TrustState::Trusted);
        fixture
            .state
            .workspace
            .replace_native_spawner(|config: NativeRuntimeConfig| {
                NativeRuntime::spawn_test_adapter(config, AGENT)
            });
        let directory = authorize_live_workspace(&fixture.state, &workspace_id).expect("trusted");
        let session_id = fixture.state.workspace.allocate_orchestration_session_id();
        let handle: WorkspaceRuntimeHandle = fixture
            .state
            .workspace
            .launch_for_orchestration(
                &directory,
                WorkspaceLaunchRequest {
                    session_id: Some(session_id),
                    workspace_id: workspace_id.clone(),
                    harness: HarnessKind::ClaudeCode,
                    title: None,
                    profile_id: None,
                    run_id: Some("run".into()),
                    member_id: Some("member".into()),
                    task_id: Some("step".into()),
                    model: None,
                    thinking_level: None,
                    instructions: None,
                    base_instructions: None,
                    service_tier: None,
                    resource_rules: None,
                    permission_mode: PermissionMode::ReadOnly,
                    network_access: false,
                    allowed_tools: None,
                    native_subagents: None,
                    dependency_history_references: Vec::new(),
                    dependency_outputs: Vec::new(),
                    coordinator: None,
                },
                Arc::new(|_| {}),
            )
            .await
            .expect("launches");
        let turns = handle.subscribe_turns().expect("turns");
        handle
            .prompt(task.into(), PromptMode::Prompt)
            .await
            .expect("accepts the task");
        Self {
            fixture,
            workspace_id,
            execution: ActiveExecution {
                handle,
                cancelling: Arc::default(),
                waiting: Arc::default(),
            },
            turns,
        }
    }

    async fn outcome(&mut self) -> Option<Result<TurnOutcome, ()>> {
        step_outcome(
            &self.fixture.state,
            &self.workspace_id,
            &self.execution,
            &mut self.turns,
            0,
        )
        .await
    }

    async fn messages(&self) -> Vec<String> {
        let snapshot = self.execution.handle.snapshot().await.expect("snapshot");
        snapshot
            .blocks
            .into_iter()
            .filter(|block| block.kind == BlockKind::User)
            .filter_map(|block| block.text)
            .collect()
    }
}

#[test]
fn a_step_goes_on_in_its_chat_after_the_limit_resets() {
    block_on(async {
        let mut step = Step::start("limit-continue", "limit:1500").await;
        assert_eq!(step.outcome().await, Some(Ok(TurnOutcome::Succeeded)));
        let messages = step.messages().await;
        assert_eq!(messages.len(), 2, "{messages:?}");
        assert_eq!(messages[1], CONTINUE);
    });
}

#[test]
fn a_step_whose_agent_process_ends_fails_instead_of_running_forever() {
    block_on(async {
        let mut step = Step::start("process-ended", "die").await;
        assert_eq!(step.outcome().await, Some(Ok(TurnOutcome::Failed)));
    });
}

#[test]
fn a_far_or_unknown_reset_fails_the_step_at_once() {
    block_on(async {
        for task in ["limit:", "limit:90000000"] {
            let mut step = Step::start("limit-far", task).await;
            assert_eq!(step.outcome().await, Some(Ok(TurnOutcome::Failed)));
            assert_eq!(step.messages().await.len(), 1);
        }
    });
}

#[test]
fn a_cancelled_step_starts_nothing_after_the_reset() {
    block_on(async {
        let mut step = Step::start("limit-cancel", "limit:3000").await;
        let execution = step.execution.clone();
        let seen_waiting = Arc::new(Mutex::new(false));
        let cancel = tokio::spawn({
            let seen_waiting = Arc::clone(&seen_waiting);
            async move {
                while !execution.waiting.load(Ordering::Acquire) {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
                *seen_waiting.lock().expect("flag") = true;
                execution.cancelling.store(true, Ordering::Release);
            }
        });
        assert_eq!(step.outcome().await, None);
        cancel.await.expect("cancels");
        assert!(*seen_waiting.lock().expect("flag"));
        assert_eq!(step.messages().await.len(), 1);
    });
}

#[test]
fn a_chat_someone_continued_or_closed_is_not_prompted_again() {
    block_on(async {
        let mut step = Step::start("limit-person", "limit:20000").await;
        let handle = step.execution.handle.clone();
        let waiting = Arc::clone(&step.execution.waiting);
        let person = tokio::spawn(async move {
            while !waiting.load(Ordering::Acquire) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            handle.send("go on".into(), PromptMode::Prompt).await
        });
        assert_eq!(step.outcome().await, Some(Ok(TurnOutcome::Succeeded)));
        person.await.expect("joins").expect("sends");
        assert_eq!(step.messages().await[1..], ["go on"]);

        let mut step = Step::start("limit-closed", "limit:20000").await;
        let handle = step.execution.handle.clone();
        let waiting = Arc::clone(&step.execution.waiting);
        tokio::spawn(async move {
            while !waiting.load(Ordering::Acquire) {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            handle.close().await
        });
        assert_eq!(step.outcome().await, Some(Ok(TurnOutcome::Failed)));
    });
}
