<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { attentionHost, type AttentionClient } from '../../host-api/attentionClient';
  import { useTranslation } from '../../features/locale/context';
  import { toasts } from '../../lib/ui/toast.svelte';
  import { fusionMembership } from '../fusion/fusionMembership.svelte';
  import { remoteMode } from '../nano/remoteMode';
  import { sessionLinks } from '../links/sessionLinks.svelte';
  import { lazyTail } from '../tail/lazyTail.svelte';
  import { useWorkspace } from '../shell/context';
  import { attention } from './attention.svelte';
  import { evaluateAttention, snapshotOf, type AttentionRaise, type AttentionSnapshot, type RuleApproval, type RuleSession, type RuleTail } from './attentionRules';
  import { AttentionToast, type SignalSource } from './attentionToast';
  import { orchestrationHost } from '../../host-api/orchestrationClient';
  import { lazyPipelines } from '../chatPipelines/lazyPipelines.svelte';
  import { RUN_KEY, watchRuns } from './runWatch';
  import { playSound } from './sounds';

  /** Reports are batched: several events in one burst are one call. */
  const REPORT_DELAY_MS = 150;

  interface Props {
    client?: AttentionClient;
  }
  let { client = attentionHost }: Props = $props();

  const store = useWorkspace();
  const t = useTranslation();
  const line = new AttentionToast(toasts);

  const readFocus = (): boolean => document.visibilityState === 'visible' && document.hasFocus();
  let focused = $state(readFocus());

  $effect(() => {
    const update = (): void => {
      focused = readFocus();
    };
    // A trusted interaction with the main WebView is current focus evidence,
    // even if document.hasFocus is still stale after returning from a native pane.
    const interacted = (event: Event): void => {
      if (event.isTrusted && document.visibilityState === 'visible') focused = true;
    };
    window.addEventListener('click', interacted, true);
    window.addEventListener('keydown', interacted, true);
    window.addEventListener('focus', update);
    window.addEventListener('blur', update);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.removeEventListener('click', interacted, true);
      window.removeEventListener('keydown', interacted, true);
      window.removeEventListener('focus', update);
      window.removeEventListener('blur', update);
      document.removeEventListener('visibilitychange', update);
    };
  });

  let previous: AttentionSnapshot | undefined;
  let flashPending = false;
  let reported = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const wantedCount = (): number => (attention.settings.badge ? attention.count : 0);

  async function flush(): Promise<void> {
    timer = undefined;
    const count = wantedCount();
    const flash = flashPending;
    flashPending = false;
    if (count === reported && !flash) return;
    reported = count;
    // A refusal leaves the host's badge unknown: the next change reports again.
    if ((await client.set({ count, flash })) !== undefined) reported = -1;
  }

  function schedule(): void {
    timer ??= setTimeout(() => void flush(), REPORT_DELAY_MS);
  }

  function observe(sessions: readonly RuleSession[], approvals: readonly RuleApproval[], loaded: readonly string[], tails: readonly RuleTail[], shown: readonly string[], isFocused: boolean): void {
    attention.setVisible(shown);
    const current = snapshotOf(sessions, approvals, loaded, tails, previous);
    const verdict = evaluateAttention(previous, current, {
      sessions,
      visible: attention.visible,
      focused: isFocused,
      unseen: new Map([...attention.unseen].filter(([id]) => !id.startsWith(RUN_KEY))),
      isSidekick: (id) => fusionMembership.peek(id)?.role === 'sidekick',
      isAgentChild: (id) => sessionLinks.isAgentChild(id),
      isReviewer: (id) => lazyTail.code?.tails.isReviewer(id) === true,
    });
    previous = current;
    const news = attention.apply(verdict);
    // A chat on screen needs no line, even when the window is behind another one.
    announce(news.length, isFocused, news.filter((item) => !attention.visible.has(item.sessionId)).map(chatSource));
  }

  function chatSource({ sessionId, kind }: AttentionRaise): SignalSource {
    const title = store.catalog.sessions.find((session) => session.id === sessionId)?.title;
    return { key: sessionId, kind, name: title || $t('A chat'), open: () => void store.openSession(sessionId) };
  }

  function announce(news: number, isFocused: boolean, unshown: readonly SignalSource[]): void {
    if (news > 0) {
      // One sound per burst, however many chats changed in this tick; the line says whose it was.
      if (attention.settings.sound) {
        void playSound(attention.settings.soundId, attention.settings.volume);
        line.add(unshown, isFocused, $t);
      }
      if (attention.settings.flash && !isFocused) flashPending = true;
    }
    schedule();
  }

  // Next steps work in chats that are not open too.
  if (!remoteMode) onMount(() => void lazyTail.load().then((code) => code?.tails.start()));

  /** The run is on screen: its own page, or the chat that started it. */
  function runShown(runId: string): boolean {
    const route = store.route;
    if (route.name === 'pipelines') return route.runId === runId;
    if (route.name !== 'chat') return false;
    const chats = lazyPipelines.code?.chatPipelines.chats ?? {};
    return [route.sessionId, ...store.shownSessions].some((id) => chats[id]?.runs.some((entry) => entry.runId === runId));
  }
  if (!remoteMode) {
    onMount(() => watchRuns(orchestrationHost, ({ id, workspaceId }, kind, name) => {
      const key = RUN_KEY + id;
      if (kind === undefined || (focused && runShown(id))) attention.markSeen(key);
      else {
        const news = attention.apply({ raised: [{ sessionId: key, kind }], cleared: [key] });
        const unshown = runShown(id) ? [] : news.map((item): SignalSource => ({
          key, kind: item.kind, name: name || $t('Untitled pipeline'), open: () => store.openRun(workspaceId, id),
        }));
        announce(news.length, focused, unshown);
      }
    }));
  }
  $effect(() => {
    if (!focused) return;
    for (const key of attention.unseen.keys()) if (key.startsWith(RUN_KEY) && runShown(key.slice(RUN_KEY.length))) untrack(() => attention.markSeen(key));
  });

  // The sessions, the approvals, what is on screen and the focus are the inputs; the rest is untracked.
  $effect(() => {
    // The first catalog read is not an observation: chats that were already there raise nothing.
    if (store.catalogLoading) return;
    const sessions: RuleSession[] = store.catalog.sessions.map((session) => ({ id: session.id, status: session.status, runId: session.runId }));
    const approvals: RuleApproval[] = store.inboxApprovals.map((item) => ({ id: item.approval.id, sessionId: item.session.id }));
    // A chat's snapshot arrives after the catalog: the requests it brings are not news.
    const loaded = Object.keys(store.snapshots);
    const tails = lazyTail.code?.tails.all ?? [];
    const route = store.route;
    // Every chat in a pane counts as seen, not only the selected one.
    const shown = route.name === 'chat' ? [route.sessionId, ...store.shownSessions] : [];
    const isFocused = focused;
    untrack(() => observe(sessions, approvals, loaded, tails, shown, isFocused));
  });

  // A source the person has seen leaves the line.
  $effect(() => {
    const waiting = new Set(attention.unseen.keys());
    untrack(() => line.retire((key) => waiting.has(key)));
  });

  // Turning the badge on or off, or clearing a chat, changes the number without a new observation.
  $effect(() => {
    void wantedCount();
    untrack(schedule);
  });

  $effect(() => () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  });
</script>
