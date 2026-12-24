import { desktopAvailable, hostRemote } from '../../host-api/transport';

/** How much of the workbench the shell offers (ADR-098). It hides entry points only: nothing stops and nothing else is stored. */
export type InterfaceMode = 'simple' | 'full';
export const INTERFACE_MODE_KEY = 'piui.interface.mode';

/** Everything Simple hides. A view asks `interfaceMode.hides(feature)` and adds its own "unless it is in use". */
export const SIMPLE_HIDDEN = [
  'pipelines',
  'runs',
  'automations',
  'library',
  'history',
  'board',
  'fusion',
  'swarm',
  'worktrees',
  'macros',
  'marks',
  'split',
  'transfer',
  'links',
  'browser',
  'computerUse',
  'extensions',
] as const;
export type InterfaceFeature = (typeof SIMPLE_HIDDEN)[number];

/**
 * A new installation has no `piui.*` key at all: it is marked `ask` until the person answers.
 * An installation that was used before this setting existed keeps Full and is not asked.
 */
function restored(): { value: InterfaceMode; pending: boolean } {
  // A remote browser shows what the paired computer allows; it has no mode.
  if (hostRemote) return { value: 'full', pending: false };
  try {
    const saved = localStorage.getItem(INTERFACE_MODE_KEY);
    if (saved === 'simple' || saved === 'full') return { value: saved, pending: false };
    if (saved === 'ask') return { value: 'full', pending: true };
    if (saved !== null || Object.keys(localStorage).some((key) => key.startsWith('piui.'))) return { value: 'full', pending: false };
    localStorage.setItem(INTERFACE_MODE_KEY, 'ask');
    return { value: 'full', pending: true };
  } catch {
    return { value: 'full', pending: false };
  }
}

/** The desktop asks; a browser (the UI Lab) asks only with `?firstRun=1`. */
function canAsk(): boolean {
  if (hostRemote) return false;
  return desktopAvailable || (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('firstRun') === '1');
}

export class InterfaceModeStore {
  value = $state<InterfaceMode>('full');
  #pending = $state(false);
  /** The choice could not be saved and lasts until the app closes. */
  sessionOnly = $state(false);
  readonly #canAsk = canAsk();

  constructor() {
    const { value, pending } = restored();
    this.value = value;
    this.#pending = pending;
  }

  /** The first-run question still waits for an answer. */
  get asks(): boolean {
    return this.#pending && this.#canAsk;
  }

  hides(feature: InterfaceFeature): boolean {
    return this.value === 'simple' && SIMPLE_HIDDEN.includes(feature);
  }

  set(value: InterfaceMode): void {
    this.value = value;
    this.#pending = false;
    try {
      localStorage.setItem(INTERFACE_MODE_KEY, value);
      this.sessionOnly = false;
    } catch {
      this.sessionOnly = true;
    }
  }
}

export const interfaceMode = new InterfaceModeStore();
