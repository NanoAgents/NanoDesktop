<script lang="ts">
  import { language, t } from '../../features/locale/language';
  import { localDateTimeToInstant, localDateTimeValue, positiveInteger } from '../../features/orchestration/scheduleForm';
  import type { DefinitionSummary, FinishedOutcome, MissedRunPolicy, OverlapPolicy, PipelineInput, ScheduleDefinition, ScheduleSnapshot, ScheduleTrigger } from '../../host-api/orchestrationClient';
  import type { TeammateStatusV1, TeammateV1 } from '../../host-api/teammatesClient';
  import { calendarFirstAfter, daySet, sortDays, validTime, weekdayNames, WEEKDAYS, WORKDAYS, type CalendarTrigger } from '../../host-api/scheduleCalendar';
  import { Button, Checkbox, Dialog, Field, Input, Segmented, Spinner, Textarea } from '../../lib/ui';
  import InputFields, { formState, formValues, type InputFormState } from '../pipelines/inputs/InputFields.svelte';
  import { checkValues, initialValues } from '../pipelines/inputs/runInputs';
  import { eventPreview, FINISHED_OUTCOMES } from './cadence';
  import { eventDraftFrom, eventDraftProblem, eventTriggerOf, startsItself, type EventDraft } from './eventDraft';
  import {
    boardMaxChildrenProblem, boardMaxChildrenValue, boardTargetAfterLaunchChange, boardTargetFor, boardTargetLabel,
    boardTargetProblem, boardWorkerSelection, eligibleBoardTeammates, eligibleBoardWorkers,
  } from './boardTarget';
  import { DEFAULT_BOARD_MAX_CHILDREN, DEFAULT_BOARD_REWORK, MAX_BOARD_REWORK, MAX_BOARD_WORKERS } from '../../../../../contracts/orchestration-host-v7';

  interface Props {
    open: boolean;
    schedule: ScheduleSnapshot | undefined;
    launchCommands: readonly DefinitionSummary[];
    teammates?: readonly TeammateV1[];
    teammateStatus?: readonly TeammateStatusV1[];
    teammatesLoading?: boolean;
    allowBoardTarget?: boolean;
    busy: boolean;
    error: string;
    loadInputs: (launchCommandId: string) => Promise<PipelineInput[]>;
    onSave: (value: ScheduleDefinition, enable: boolean) => Promise<boolean>;
  }
  let {
    open = $bindable(false), schedule, launchCommands, teammates = [], teammateStatus = [], teammatesLoading = false,
    allowBoardTarget = true, busy, error, loadInputs, onSave,
  }: Props = $props();

  /** Placeholder value for a saved target that is no longer selectable; never a real teammate id. */
  const UNAVAILABLE_BOARD_TARGET = '__saved_board_target__';

  let inputs = $state.raw<PipelineInput[]>([]);
  let inputsLoading = $state(false);
  let form = $state<InputFormState>({ values: {}, numbers: {} });
  let inputErrors = $state<Record<string, string>>({});
  let inputsRequest = 0;

  type Mode = 'schedule' | 'event';
  type TimedKind = Exclude<ScheduleTrigger['type'], 'event'>;

  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  let id = $state('');
  let name = $state('');
  let nameTouched = $state(false);
  let launchCommandId = $state('');
  let mode = $state<Mode>('schedule');
  let kind = $state<TimedKind>('calendar');
  let time = $state('09:00');
  let days = $state<number[]>([...WEEKDAYS]);
  let localAt = $state('');
  let every = $state('1');
  let unit = $state<'minutes' | 'hours'>('hours');
  let missed = $state<MissedRunPolicy>('skip');
  let overlap = $state<OverlapPolicy>('skip');
  let boardTargetId = $state('');
  let boardTargetExplicit = $state(false);
  let boardWorkerIds = $state<string[]>([]);
  let boardWorkerExplicitIds = $state<string[]>([]);
  let boardMaxChildren = $state(String(DEFAULT_BOARD_MAX_CHILDREN));
  let boardMaxRework = $state(String(DEFAULT_BOARD_REWORK));
  let problem = $state('');
  let timeZone = $state(zone);
  let draft = $state<EventDraft>(eventDraftFrom(undefined, ''));

  /** Next whole quarter hour in the local zone, as a datetime-local value. */
  function soon(): string {
    const date = new Date(Date.now() + 15 * 60_000);
    date.setMinutes(Math.ceil(date.getMinutes() / 15) * 15, 0, 0);
    return localDateTimeValue(date.toISOString(), zone);
  }

  $effect(() => {
    if (!open) return;
    const value = schedule?.value;
    id = value?.id ?? crypto.randomUUID();
    name = value?.name ?? '';
    nameTouched = !!value;
    const target = value?.launchCommandId ?? launchCommands[0]?.id ?? '';
    launchCommandId = target;
    const trigger = value?.trigger;
    const timed = trigger?.type === 'event' ? undefined : trigger;
    mode = trigger?.type === 'event' ? 'event' : 'schedule';
    timeZone = timed?.timeZone ?? zone;
    kind = timed?.type ?? 'calendar';
    localAt = timed && timed.type !== 'calendar' ? localDateTimeValue(timed.type === 'once' ? timed.at : timed.anchorAt, timeZone) : soon();
    every = timed?.type === 'interval' ? String(timed.every) : '1';
    unit = timed?.type === 'interval' ? timed.unit : 'hours';
    time = timed?.type === 'calendar' ? timed.time : '09:00';
    days = timed?.type === 'calendar' ? sortDays(timed.days) : [...WEEKDAYS];
    missed = value?.missedRunPolicy ?? 'skip';
    overlap = value?.boardTarget ? 'skip' : value?.overlapPolicy ?? 'skip';
    const savedTarget = value?.boardTarget;
    boardTargetId = savedTarget?.teammateId ?? '';
    boardTargetExplicit = false;
    boardWorkerIds = savedTarget?.workers?.map((worker) => worker.teammateId) ?? [];
    boardWorkerExplicitIds = [];
    boardMaxChildren = String(savedTarget?.maxChildren ?? DEFAULT_BOARD_MAX_CHILDREN);
    boardMaxRework = String(savedTarget?.maxRework ?? DEFAULT_BOARD_REWORK);
    // A new rule waits for another pipeline than the one it starts. Reading
    // `launchCommandId` here would re-run this reset on every pipeline change.
    const other = launchCommands.find((command) => command.id !== target) ?? launchCommands[0];
    draft = eventDraftFrom(trigger, other?.id ?? '');
    problem = '';
  });

  // Editing another rule with the same pipeline must not apply an older
  // response over the reopened form. The request token invalidates every load
  // that started before the current open/schedule/pipeline.
  const editKey = $derived(schedule ? `${schedule.value.id}\u0000${schedule.revision}\u0000${schedule.value.launchCommandId}` : 'new');
  $effect(() => {
    if (!open) {
      inputsRequest += 1;
      inputsLoading = false;
      return;
    }
    const request = ++inputsRequest;
    const target = launchCommandId;
    const key = `${editKey}\u0000${target}`;
    void key;
    inputs = [];
    inputsLoading = target !== '';
    inputErrors = {};
    form = { values: {}, numbers: {} };
    if (target === '') return;
    const saved = schedule?.value.launchCommandId === target ? (schedule.value.inputs ?? {}) : {};
    void loadInputs(target)
      .then((declared) => {
        if (inputsRequest !== request) return;
        inputs = declared;
        form = formState(declared, { ...initialValues(declared), ...saved });
        inputErrors = {};
      })
      .catch(() => {
        if (inputsRequest === request) inputs = [];
      })
      .finally(() => {
        if (inputsRequest === request) inputsLoading = false;
      });
  });

  // Until the person names it, the schedule is named after its pipeline.
  $effect(() => {
    if (!nameTouched) name = launchCommands.find((command) => command.id === launchCommandId)?.name ?? '';
  });

  const instant = $derived(localDateTimeToInstant(localAt, timeZone));
  const interval = $derived(positiveInteger(every));

  const locale = $derived($language === 'ru' ? 'ru-RU' : 'en-US');
  const shortDays = $derived(weekdayNames(locale));
  const longDays = $derived(weekdayNames(locale, 'long'));
  const preset = $derived(daySet(days));
  const pipelineIds = $derived(launchCommands.map((command) => command.id));
  const eligibleTargets = $derived(eligibleBoardTeammates(teammates, teammateStatus, launchCommandId));
  const boardTargetIssue = $derived(
    allowBoardTarget && !teammatesLoading
      ? boardTargetProblem(boardTargetId, eligibleTargets, schedule?.value.boardTarget, boardTargetExplicit)
      : '',
  );
  const boardTargetSelectable = $derived(boardTargetId !== '' && boardTargetIssue === '');
  const boardLinked = $derived(boardTargetId !== '');
  const selectedBoardTarget = $derived(eligibleTargets.find((target) => target.id === boardTargetId));
  const boardTargetStaleLabel = $derived(boardTargetLabel(boardTargetId, teammates));
  const boardTargetInOptions = $derived(eligibleTargets.some((target) => target.id === boardTargetId));
  const boardTargetNeedsPlaceholder = $derived(boardTargetId !== '' && (!boardTargetSelectable || !boardTargetInOptions));
  const boardTargetValue = $derived(
    boardTargetId === '' ? '' : boardTargetNeedsPlaceholder ? UNAVAILABLE_BOARD_TARGET : boardTargetId,
  );
  const savedBoardTargetIssue = $derived(boardTargetIssue === 'saved-changed' || boardTargetIssue === 'saved-unavailable');
  const eligibleWorkerTargets = $derived(eligibleBoardWorkers(teammates, teammateStatus, boardTargetId));
  const savedBoardWorkers = $derived(schedule?.value.boardTarget?.workers ?? []);
  const boardWorkerSelectionState = $derived(
    boardWorkerSelection(boardWorkerIds, eligibleWorkerTargets, savedBoardWorkers, boardWorkerExplicitIds, boardTargetId),
  );
  const boardWorkerIssues = $derived(teammatesLoading ? [] : boardWorkerSelectionState.issues);
  const unavailableWorkerIds = $derived(
    boardTargetId === '' ? [] : boardWorkerIds.filter((id) => !eligibleWorkerTargets.some((option) => option.id === id)),
  );
  const workerLimitReached = $derived(boardWorkerIds.length >= MAX_BOARD_WORKERS);
  const boardMaxChildrenIssue = $derived(boardMaxChildrenProblem(boardMaxChildren));
  const savedWorkerIssues = $derived(
    boardWorkerIssues.filter((issue) => issue.kind === 'saved-changed' || issue.kind === 'saved-unavailable'),
  );
  const maxWorkerIssue = $derived(boardWorkerIssues.find((issue) => issue.kind === 'limit'));
  const chooseWorkerIssue = $derived(
    boardWorkerIssues.find((issue) => issue.kind === 'choose' || issue.kind === 'self'),
  );

  function pipelineName(commandId: string): string {
    const command = launchCommands.find((item) => item.id === commandId);
    return command ? command.name || $t('Untitled pipeline') : '';
  }

  function teammateWake(teammateId: string): string {
    const teammate = teammates.find((item) => item.id === teammateId);
    switch (teammate?.wake.onAssign) {
      case 'always':
        return $t('Starts when assigned');
      case 'never':
        return $t('Starts only when you press Start run');
      default:
        return $t('Asks before starting');
    }
  }

  function toggleWorker(teammateId: string, checked: boolean): void {
    if (checked) {
      if (boardWorkerIds.length >= MAX_BOARD_WORKERS || boardWorkerIds.includes(teammateId)) return;
      boardWorkerIds = [...boardWorkerIds, teammateId];
      if (!boardWorkerExplicitIds.includes(teammateId)) boardWorkerExplicitIds = [...boardWorkerExplicitIds, teammateId];
    } else {
      boardWorkerIds = boardWorkerIds.filter((id) => id !== teammateId);
      boardWorkerExplicitIds = boardWorkerExplicitIds.filter((id) => id !== teammateId);
    }
  }

  const OUTCOME_LABELS: Record<FinishedOutcome, string> = {
    succeeded: 'Succeeds',
    failed: 'Fails',
    cancelled: 'Is stopped',
  };

  function toggleOutcome(outcome: FinishedOutcome, checked: boolean): void {
    const rest = draft.outcomes.filter((item) => item !== outcome);
    draft.outcomes = checked ? [...rest, outcome] : rest;
  }

  function toggleDay(day: number): void {
    days = days.includes(day) ? days.filter((item) => item !== day) : sortDays([...days, day]);
  }

  /** A changed rule applies from the moment it is saved; an unchanged one keeps its start. */
  function calendarTrigger(): CalendarTrigger {
    const previous = schedule?.value.trigger;
    const sorted = sortDays(days);
    const unchanged = previous?.type === 'calendar' && previous.time === time && previous.timeZone === timeZone
      && sortDays(previous.days).join() === sorted.join();
    const startsAt = unchanged ? previous.startsAt : new Date(Math.floor(Date.now() / 1000) * 1000).toISOString().replace('.000Z', 'Z');
    return { type: 'calendar', time, days: sorted, startsAt, timeZone };
  }

  const nextRun = $derived.by(() => {
    if (mode !== 'schedule' || kind !== 'calendar' || !validTime(time) || days.length === 0) return '';
    const now = Date.now();
    const at = calendarFirstAfter({ type: 'calendar', time, days, startsAt: new Date(now).toISOString(), timeZone }, now);
    return at === undefined
      ? ''
      : new Date(at).toLocaleString(locale, { timeZone, weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  });

  /** What a valid event rule will do, in plain words. */
  const eventNotes = $derived.by(() => {
    if (mode !== 'event') return [];
    const trigger = eventTriggerOf(draft, pipelineIds);
    return trigger ? eventPreview(trigger.event, pipelineName(launchCommandId) || $t('the pipeline'), $t, pipelineName) : [];
  });
  const selfLoop = $derived(mode === 'event' && startsItself(draft, launchCommandId));

  function resetBoardTargetExtras(): void {
    boardWorkerIds = [];
    boardWorkerExplicitIds = [];
    boardMaxChildren = String(DEFAULT_BOARD_MAX_CHILDREN);
    boardMaxRework = String(DEFAULT_BOARD_REWORK);
  }

  function changeLaunchCommand(next: string): void {
    if (next === launchCommandId) return;
    launchCommandId = next;
    boardTargetId = boardTargetAfterLaunchChange(next, boardTargetId, teammates, teammateStatus);
    boardTargetExplicit = false;
    resetBoardTargetExtras();
  }

  function changeBoardTarget(next: string): void {
    if (next === UNAVAILABLE_BOARD_TARGET) return;
    const targetChanged = next !== boardTargetId;
    boardTargetId = next;
    boardTargetExplicit = true;
    // A different director changes who may delegate: never carry the old
    // worker allowlist or child limit over to the new target.
    if (targetChanged) resetBoardTargetExtras();
    if (next !== '') overlap = 'skip';
  }

  function timingProblem(): string {
    if (mode === 'event') return eventDraftProblem(draft, pipelineIds, $t);
    if (kind === 'calendar') return !validTime(time) ? 'Choose a time.' : days.length === 0 ? 'Choose at least one day.' : '';
    if (!instant.ok) {
      return instant.reason === 'nonexistent'
        ? 'This local time does not exist because the clock changes. Choose another time.'
        : instant.reason === 'ambiguous'
          ? 'This local time occurs twice because the clock changes. Choose another time.'
          : 'Choose a valid date and time.';
    }
    return kind === 'interval' && interval === undefined ? 'Enter a positive whole-number interval.' : '';
  }

  function trigger(): ScheduleTrigger | undefined {
    if (mode === 'event') return eventTriggerOf(draft, pipelineIds);
    if (kind === 'calendar') return calendarTrigger();
    if (!instant.ok) return undefined;
    return kind === 'once'
      ? { type: 'once', at: instant.instant, timeZone }
      : { type: 'interval', every: interval ?? 1, unit, anchorAt: instant.instant, timeZone };
  }

  function build(): ScheduleDefinition | undefined {
    const workerStale = savedWorkerIssues.length > 0;
    const maxChildrenValue = boardMaxChildrenValue(boardMaxChildren);
    problem = !name.trim()
      ? 'Enter a schedule name.'
      : !launchCommands.some((command) => command.id === launchCommandId)
        ? 'Choose a pipeline.'
        : allowBoardTarget && teammatesLoading && (boardTargetId !== '' || boardWorkerIds.length > 0)
          ? 'Wait for the teammate list to finish loading.'
          : savedBoardTargetIssue
            ? 'Saved board target has changed or is no longer available. Choose a teammate or no board card.'
            : boardTargetIssue === 'choose'
              ? 'Choose an available board teammate or no board card.'
              : workerStale
                ? 'Saved workers have changed or are no longer available. Re-select or remove them.'
                : maxWorkerIssue
                  ? 'Choose at most 8 workers.'
                  : chooseWorkerIssue
                    ? 'Choose an available worker or remove it.'
                    : allowBoardTarget && boardMaxChildrenIssue === 'range'
                      ? 'Enter a whole number from 1 to 8.'
                      : timingProblem();
    const timing = problem ? undefined : trigger();
    if (!timing) return undefined;
    const checked = checkValues(inputs, formValues(inputs, form));
    inputErrors = checked.errors;
    if (Object.keys(checked.errors).length) {
      problem = 'Fill in the pipeline inputs below.';
      return undefined;
    }
    const boardTarget = allowBoardTarget
      ? boardTargetFor(boardTargetId, eligibleTargets, boardTargetExplicit, schedule?.value.boardTarget, {
          workers: boardWorkerSelectionState.workers,
          maxChildren: maxChildrenValue,
          maxRework: Number(boardMaxRework),
        })
      : undefined;
    const { inputs: _previousInputs, boardTarget: _previousBoardTarget, ...previous } = schedule?.value ?? ({} as Partial<ScheduleDefinition>);
    return {
      ...previous,
      id,
      name: name.trim(),
      launchCommandId,
      trigger: timing,
      // Events are never replayed after a restart; the host requires "skip".
      missedRunPolicy: mode === 'event' ? 'skip' : missed,
      overlapPolicy: boardTarget ? 'skip' : overlap,
      ...(Object.keys(checked.values).length ? { inputs: checked.values } : {}),
      ...(boardTarget ? { boardTarget } : {}),
    };
  }

  async function submit(enable: boolean): Promise<void> {
    const value = build();
    if (!value) return;
    if (await onSave(value, enable)) open = false;
  }
</script>

<Dialog bind:open title={schedule ? $t('Edit automation') : $t('New automation')} size="md">
  <form class="form" id="schedule-form" onsubmit={(event) => { event.preventDefault(); void submit(true); }} novalidate>
    <Field label={$t('Pipeline to run')} for="schedule-pipeline">
      <select id="schedule-pipeline" class="select" value={launchCommandId} disabled={busy} onchange={(event) => changeLaunchCommand(event.currentTarget.value)}>
        {#if launchCommands.length === 0}<option value="">{$t('No saved pipelines')}</option>{/if}
        {#each launchCommands as command (command.id)}
          <option value={command.id}>{command.name || $t('Untitled pipeline')}</option>
        {/each}
      </select>
    </Field>
    {#if allowBoardTarget}
      <Field label={$t('Board card')} for="schedule-board-target" optionalLabel={$t('optional')}>
        <select id="schedule-board-target" class="select" value={boardTargetValue} disabled={busy} onchange={(event) => changeBoardTarget(event.currentTarget.value)}>
          <option value="">{$t('No board card (ordinary schedule)')}</option>
          {#if boardTargetNeedsPlaceholder}
            <option value={UNAVAILABLE_BOARD_TARGET} disabled>
              {teammatesLoading
                ? $t('Loading…')
                : savedBoardTargetIssue
                  ? $t('Saved target {0} (unavailable)', [boardTargetStaleLabel])
                  : $t('Selected target {0} (unavailable)', [boardTargetStaleLabel])}
            </option>
          {/if}
          {#each eligibleTargets as target (target.id)}
            <option value={target.id}>@{target.handle} · {target.name}</option>
          {/each}
        </select>
        {#if teammatesLoading}
          <p class="note"><Spinner size={12} /> {$t('Loading teammates…')}</p>
        {:else if savedBoardTargetIssue}
          <p class="note note--warn" role="status">{$t('Saved target {0} has changed or is no longer available for this pipeline. Choose a teammate or no board card.', [boardTargetStaleLabel])}</p>
        {:else if boardTargetIssue === 'choose'}
          <p class="note note--warn" role="status">{$t('Selected target {0} is no longer available. Choose a teammate or no board card.', [boardTargetStaleLabel])}</p>
        {:else if boardLinked && selectedBoardTarget}
          <p class="note note--warn">{$t('When due, Nano Desktop creates a tracked board card for {0}. Needs the board in automatic mode and a Pi, Codex or Claude Code agent director (not a model-only, callable or conditional step). One final read-only synthesis also uses tokens; no extra approval is asked inside the director run.', [`@${selectedBoardTarget.handle}`])}</p>
        {:else if eligibleTargets.length === 0}
          <p class="note">{$t('No teammate runs this pipeline with board read, create and assign permissions. Enable them on the Team screen.')}</p>
        {/if}
      </Field>
      {#if boardTargetId !== ''}
        <Field label={$t('Allowed workers')} optionalLabel={$t('optional')} description={$t('Choose teammates the coordinator may assign child cards to. None are selected by default.')}>
          {#if teammatesLoading}
            <p class="note"><Spinner size={12} /> {$t('Loading teammates…')}</p>
          {:else}
            <fieldset class="workers" disabled={busy}>
              <legend>{$t('Teammates the coordinator may assign')}</legend>
              {#if eligibleWorkerTargets.length === 0 && unavailableWorkerIds.length === 0}
                <p class="note">{$t('No other enabled assignable teammate is available.')}</p>
              {/if}
              {#each eligibleWorkerTargets as worker (worker.id)}
                <Checkbox
                  label={`@${worker.handle} · ${worker.name}`}
                  description={teammateWake(worker.id)}
                  checked={boardWorkerIds.includes(worker.id)}
                  disabled={busy || (!boardWorkerIds.includes(worker.id) && workerLimitReached)}
                  onCheckedChange={(checked) => toggleWorker(worker.id, checked)}
                />
              {/each}
              {#each unavailableWorkerIds as teammateId (teammateId)}
                <Checkbox
                  label={$t('Saved worker {0} (unavailable)', [boardTargetLabel(teammateId, teammates)])}
                  checked={boardWorkerIds.includes(teammateId)}
                  disabled={busy}
                  onCheckedChange={(checked) => toggleWorker(teammateId, checked)}
                />
              {/each}
            </fieldset>
            {#if workerLimitReached}
              <p class="note">{$t('Choose at most 8 workers.')}</p>
            {/if}
            {#each boardWorkerIssues as issue (issue.kind + issue.teammateId)}
              {#if issue.kind === 'saved-changed'}
                <p class="note note--warn" role="status">{$t('Saved worker {0} has changed since the automation was saved. Re-select it to accept the current version or remove it.', [boardTargetLabel(issue.teammateId, teammates)])}</p>
              {:else if issue.kind === 'saved-unavailable'}
                <p class="note note--warn" role="status">{$t('Saved worker {0} is no longer available. Remove it or choose another teammate.', [boardTargetLabel(issue.teammateId, teammates)])}</p>
              {/if}
            {/each}
            <p class="note">{$t('Only workers set to “Starts when assigned” start a run on their own. “Ask me” waits for you in the Inbox; “Starts only when you press Start run” only assigns the card.')}</p>
          {/if}
        </Field>
        <Field label={$t('Maximum child cards per run')} for="schedule-max-children" description={$t('1 to 8. Default 8.')}>
          <Input id="schedule-max-children" inputmode="numeric" value={boardMaxChildren} disabled={busy} oninput={(event) => (boardMaxChildren = event.currentTarget.value)} />
          {#if boardMaxChildrenIssue === 'range' && !teammatesLoading}
            <p class="note note--warn" role="status">{$t('Enter a whole number from 1 to 8.')}</p>
          {/if}
        </Field>
        <Field label={$t('Automatic reworks per run')}>
          <Segmented
            label={$t('Automatic reworks per run')}
            bind:value={boardMaxRework}
            options={Array.from({ length: MAX_BOARD_REWORK + 1 }, (_, count) => ({ value: String(count), label: String(count) }))}
          />
        </Field>
      {/if}
    {/if}
    <Field label={$t('Name')} for="schedule-name">
      <Input id="schedule-name" value={name} disabled={busy} oninput={(event) => { name = event.currentTarget.value; nameTouched = true; }} />
    </Field>
    <Field label={$t('Start')}>
      <Segmented
        label={$t('Start')}
        bind:value={mode}
        options={[
          { value: 'schedule', label: $t('On a schedule') },
          { value: 'event', label: $t('After an event') },
        ]}
      />
    </Field>
    {#if mode === 'schedule'}
      <Field label={$t('When')}>
        <Segmented
          label={$t('When')}
          bind:value={kind}
          options={[
            { value: 'calendar', label: $t('On days') },
            { value: 'interval', label: $t('Interval') },
            { value: 'once', label: $t('Once') },
          ]}
        />
      </Field>
      {#if kind === 'calendar'}
        <fieldset class="days" disabled={busy}>
          <legend>{$t('Days')}</legend>
          <div class="days__line">
            <div class="days__toggles">
              {#each WEEKDAYS as day, index (day)}
                <button type="button" class="day" aria-pressed={days.includes(day)} aria-label={longDays[index]} title={longDays[index]} onclick={() => toggleDay(day)}>
                  {shortDays[index]}
                </button>
              {/each}
            </div>
            <div class="days__presets">
              <button type="button" class="preset" aria-pressed={preset === 'every'} onclick={() => (days = [...WEEKDAYS])}>{$t('Every day')}</button>
              <button type="button" class="preset" aria-pressed={preset === 'workdays'} onclick={() => (days = [...WORKDAYS])}>{$t('Weekdays')}</button>
            </div>
          </div>
        </fieldset>
        <div class="row">
          <Field label={$t('Time')} for="schedule-time" description={$t('Time zone: {0}', [timeZone])}>
            <input id="schedule-time" class="select" type="time" bind:value={time} disabled={busy} />
          </Field>
        </div>
        {#if nextRun}<p class="note">{$t('Next run: {0}', [nextRun])}</p>{/if}
      {:else}
        <div class="row">
          <Field label={kind === 'once' ? $t('Run at') : $t('First run at')} for="schedule-at" description={$t('Time zone: {0}', [timeZone])}>
            <input id="schedule-at" class="select" type="datetime-local" bind:value={localAt} disabled={busy} />
          </Field>
          {#if kind === 'interval'}
            <Field label={$t('Repeat every')} for="schedule-every">
              <div class="every">
                <Input id="schedule-every" inputmode="numeric" value={every} disabled={busy} oninput={(event) => (every = event.currentTarget.value)} />
                <select class="select" aria-label={$t('Interval unit')} bind:value={unit} disabled={busy}>
                  <option value="minutes">{$t('minutes')}</option>
                  <option value="hours">{$t('hours')}</option>
                </select>
              </div>
            </Field>
          {/if}
        </div>
      {/if}
    {:else}
      <Field label={$t('Event')}>
        <Segmented
          label={$t('Event')}
          bind:value={draft.kind}
          options={[
            { value: 'run-finished', label: $t('When a pipeline finishes') },
            { value: 'files-changed', label: $t('When files change') },
          ]}
        />
      </Field>
      {#if draft.kind === 'run-finished'}
        <Field label={$t('Pipeline to wait for')} for="schedule-source">
          <select id="schedule-source" class="select" bind:value={draft.sourceId} disabled={busy}>
            {#if launchCommands.length === 0}<option value="">{$t('No saved pipelines')}</option>{/if}
            {#each launchCommands as command (command.id)}
              <option value={command.id}>{command.name || $t('Untitled pipeline')}</option>
            {/each}
          </select>
        </Field>
        <fieldset class="outcomes" disabled={busy}>
          <legend>{$t('Start when that pipeline')}</legend>
          <div class="outcomes__line">
            {#each FINISHED_OUTCOMES as outcome (outcome)}
              <Checkbox
                label={$t(OUTCOME_LABELS[outcome])}
                checked={draft.outcomes.includes(outcome)}
                disabled={busy}
                onCheckedChange={(checked) => toggleOutcome(outcome, checked)}
              />
            {/each}
          </div>
        </fieldset>
        {#if selfLoop}
          <p class="note note--warn" role="status">{$t('Each run starts the next one, up to 3 automatic runs in a row.')}</p>
        {/if}
      {:else}
        <Field label={$t('Files to watch')} for="schedule-include">
          <Textarea id="schedule-include" bind:value={draft.include} minRows={2} maxRows={6} placeholder="src/**/*.ts" spellcheck="false" disabled={busy} />
        </Field>
        <Field label={$t('Ignore')} for="schedule-exclude" optionalLabel={$t('optional')}>
          <Textarea id="schedule-exclude" bind:value={draft.exclude} minRows={1} maxRows={4} placeholder="src/generated/**" spellcheck="false" disabled={busy} />
        </Field>
        <Field label={$t('Wait until files are quiet for')} for="schedule-debounce">
          <div class="every">
            <Input id="schedule-debounce" inputmode="numeric" value={draft.debounce} disabled={busy} oninput={(event) => (draft.debounce = event.currentTarget.value)} />
            <span class="unit">{$t('seconds')}</span>
          </div>
        </Field>
      {/if}
      {#each eventNotes as line (line)}
        <p class="note">{line}</p>
      {/each}
    {/if}
    {#if mode === 'schedule'}
      <Field label={$t('If Nano Desktop was closed or paused at that time')}>
        <Segmented
          label={$t('If Nano Desktop was closed or paused at that time')}
          bind:value={missed}
          options={[
            { value: 'skip', label: $t('Skip it') },
            { value: 'coalesce', label: $t('Run once when Nano Desktop opens') },
          ]}
        />
      </Field>
    {/if}
    <Field label={$t('If the previous run is still working')}>
      <Segmented
        label={$t('If the previous run is still working')}
        bind:value={overlap}
        options={[
          { value: 'skip', label: $t('Skip this time') },
          { value: 'allow', label: $t('Start another run'), disabled: boardLinked },
        ]}
      />
      {#if boardLinked}<p class="note">{$t('Board-linked automations always skip a run while the previous run is still working.')}</p>{/if}
    </Field>
    {#if inputsLoading}
      <p class="note"><Spinner size={12} /> {$t('Loading pipeline inputs…')}</p>
    {:else if inputs.length}
      <fieldset class="inputs">
        <legend>{$t('Inputs for every run')}</legend>
        <InputFields {inputs} bind:form errors={inputErrors} idPrefix="schedule-input" disabled={busy} />
      </fieldset>
    {/if}
    {#if problem || error}<p class="error" role="alert">{$t(problem || error)}</p>{/if}
  </form>
  {#snippet footer()}
    <Button variant="ghost" onclick={() => (open = false)}>{$t('Cancel')}</Button>
    <Button disabled={busy || launchCommands.length === 0} onclick={() => void submit(false)}>{$t('Save, keep paused')}</Button>
    <Button variant="primary" type="submit" form="schedule-form" loading={busy} disabled={launchCommands.length === 0}>{$t('Save and turn on')}</Button>
  {/snippet}
</Dialog>

<style>
  .form {
    display: grid;
    gap: var(--piui-space-4);
  }
  .row {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
    gap: var(--piui-space-3);
  }
  .every {
    display: grid;
    grid-template-columns: 80px 1fr;
    align-items: center;
    gap: var(--piui-space-2);
  }
  .unit {
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
  }
  .days,
  .outcomes,
  .workers {
    display: grid;
    gap: 6px;
    min-width: 0;
    margin: 0;
    padding: 0;
    border: 0;
  }
  .days legend,
  .outcomes legend,
  .workers legend {
    margin-bottom: 6px;
    padding: 0;
    color: var(--piui-text);
    font-size: var(--piui-text-sm);
    font-weight: var(--piui-weight-medium);
  }
  .outcomes__line {
    display: flex;
    flex-wrap: wrap;
    gap: var(--piui-space-4);
  }
  .workers {
    gap: var(--piui-space-2);
  }
  .days__line {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--piui-space-3);
  }
  .days__toggles,
  .days__presets {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .day,
  .preset {
    height: 32px;
    padding: 0 10px;
    border: 1px solid var(--piui-border);
    border-radius: var(--piui-radius-sm);
    background: var(--piui-surface-1);
    color: var(--piui-text-muted);
    font: inherit;
    font-size: var(--piui-text-sm);
    cursor: pointer;
  }
  .day {
    min-width: 44px;
  }
  .preset {
    border-color: var(--piui-border-subtle);
    border-radius: var(--piui-radius-full);
    background: transparent;
  }
  .day:hover:not(:disabled),
  .preset:hover:not(:disabled) {
    color: var(--piui-text);
  }
  .day[aria-pressed='true'] {
    border-color: var(--piui-accent);
    background: var(--piui-accent-soft);
    color: var(--piui-text);
  }
  .preset[aria-pressed='true'] {
    border-color: var(--piui-border);
    background: var(--piui-surface-2);
    color: var(--piui-text);
  }
  .day:focus-visible,
  .preset:focus-visible {
    outline: 2px solid var(--piui-focus);
    outline-offset: 1px;
  }
  .day:disabled,
  .preset:disabled {
    cursor: default;
    opacity: 0.6;
  }
  .select {
    width: 100%;
    height: 32px;
    padding: 0 8px;
    border: 1px solid var(--piui-border);
    border-radius: var(--piui-radius-sm);
    background: var(--piui-surface-1);
    color: var(--piui-text);
    font: inherit;
  }
  .inputs {
    display: grid;
    gap: var(--piui-space-3);
    margin: 0;
    padding: var(--piui-space-3);
    border: 1px solid var(--piui-border-subtle);
    border-radius: var(--piui-radius-md);
  }
  .inputs legend {
    padding: 0 4px;
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
    font-weight: var(--piui-weight-semibold);
  }
  .note {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0;
    color: var(--piui-text-muted);
    font-size: var(--piui-text-sm);
  }
  .note--warn {
    color: var(--piui-warning-text);
  }
  .error {
    margin: 0;
    color: var(--piui-danger);
    font-size: var(--piui-text-sm);
  }
</style>
