import type { NanoCompanyStatusV1 } from '../../../../contracts/nano-company-v1';
import { hostInvoke, hostRemote, type HostInvoke } from './transport';

export type { NanoCompanyStatusV1 } from '../../../../contracts/nano-company-v1';

/**
 * Client of the company server portal v1.
 *
 * The Rust host owns the saved address and the separate isolated portal window.
 * Every command uses top-level invoke arguments (no `request` wrapper), makes
 * no external network calls from the WebView, validates every answer shape, and
 * maps host failures to typed codes without forwarding raw host text.
 */
export const NANO_COMPANY_COMMANDS = {
  status: 'nano_company_status_v1',
  save: 'nano_company_save_v1',
  open: 'nano_company_open_v1',
  forget: 'nano_company_forget_v1',
} as const;

export const NANO_COMPANY_ERROR_CODES = [
  'invalid-address',
  'unavailable',
  'changed',
  'close-first',
  'storage',
  'open-failed',
] as const;

export type NanoCompanyErrorCodeV1 = (typeof NANO_COMPANY_ERROR_CODES)[number];
export type NanoCompanyErrorCode = NanoCompanyErrorCodeV1 | 'unsupported-host' | 'unknown';

/** English source strings for host/client failures (translated in `features/locale/ru/companyServer.ts`). */
export const NANO_COMPANY_ERROR_COPY: Readonly<Record<NanoCompanyErrorCode, string>> = {
  'invalid-address': 'Enter a valid company server address starting with https://.',
  unavailable: 'Company server is unavailable right now.',
  changed: 'The saved server address changed. Check the current address and try again.',
  'close-first': 'Close the company window first, then try again.',
  storage: 'Could not read or save the company server address on this device.',
  'open-failed': 'Could not open the company window. Check the address and try again.',
  'unsupported-host': 'This version of Nano Desktop does not support a separate company server yet.',
  unknown: 'Could not complete the company server action.',
};

export type CompanyOriginValidationError =
  | 'empty'
  | 'https-required'
  | 'credentials-not-allowed'
  | 'origin-only'
  | 'local-address'
  | 'invalid-address';

/** English source strings for client-side address input checks. */
export const COMPANY_ORIGIN_VALIDATION_COPY: Readonly<Record<CompanyOriginValidationError, string>> = {
  empty: 'Enter the company server address starting with https://.',
  'https-required': 'The address must start with https://.',
  'credentials-not-allowed': 'Do not include a username or password in the address. Sign in inside the company window.',
  'origin-only': 'Enter only the server address without a path, parameters or fragment.',
  'local-address': 'Use the company server address, not a local address on this computer.',
  'invalid-address': 'Enter a valid company server address starting with https://.',
};

export type CompanyOriginParseResult =
  | { readonly ok: true; readonly origin: string; readonly normalized: boolean }
  | { readonly ok: false; readonly reason: CompanyOriginValidationError };

export class NanoCompanyOperationError extends Error {
  constructor(
    readonly code: NanoCompanyErrorCode,
    message: string = NANO_COMPANY_ERROR_COPY[code],
  ) {
    super(message);
    this.name = 'NanoCompanyOperationError';
  }
}

const MAX_ORIGIN_BYTES = 512;
const MAX_HOSTNAME_LENGTH = 253;
const MAX_DNS_LABEL_LENGTH = 63;
const NANO_PUBLIC_SITE = 'nanoagents.ru';
const LOCAL_FORBIDDEN_DOMAINS = [
  'localhost',
  'tauri.localhost',
  'piui-plugin.localhost',
  'asset.localhost',
  'ipc.localhost',
] as const;
const DNS_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const ALL_DIGITS_RE = /^[0-9]+$/;
const IPV4_OCTET_RE = /^(?:0|[1-9][0-9]{0,2})$/;
const PORT_RE = /^[1-9][0-9]{0,4}$/;
const MISSING_COMMAND_RE =
  /^(?:command\s+nano_company_[a-z0-9_]+\s+not\s+found|unknown\s+command(?:\s*:\s*|\s+)nano_company_[a-z0-9_]+)$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isKnownErrorCode(value: unknown): value is NanoCompanyErrorCodeV1 {
  return typeof value === 'string' && (NANO_COMPANY_ERROR_CODES as readonly string[]).includes(value);
}

function parseErrorString(text: string): NanoCompanyErrorCode | undefined {
  if (isKnownErrorCode(text)) return text;
  const trimmed = text.trim();
  if (isKnownErrorCode(trimmed)) return trimmed;
  if (MISSING_COMMAND_RE.test(trimmed)) return 'unsupported-host';
  if (trimmed.startsWith('"') || trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isKnownErrorCode(parsed)) return parsed;
      if (isRecord(parsed) && isKnownErrorCode(parsed.code)) return parsed.code;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** Maps a rejected IPC invoke to a typed error; raw host text is never forwarded. */
export function nanoCompanyError(cause: unknown): NanoCompanyOperationError {
  if (cause instanceof NanoCompanyOperationError) return cause;
  if (typeof cause === 'string') {
    return new NanoCompanyOperationError(parseErrorString(cause) ?? 'unknown');
  }
  if (cause instanceof Error) {
    return new NanoCompanyOperationError(parseErrorString(cause.message) ?? 'unknown');
  }
  if (isRecord(cause)) {
    if (isKnownErrorCode(cause.code)) return new NanoCompanyOperationError(cause.code);
    if (typeof cause.message === 'string') {
      return new NanoCompanyOperationError(parseErrorString(cause.message) ?? 'unknown');
    }
  }
  return new NanoCompanyOperationError('unknown');
}

function isControlChar(code: number): boolean {
  return code <= 0x001f || (code >= 0x007f && code <= 0x009f);
}

function isWhitespaceChar(code: number): boolean {
  return (
    code === 0x0020
    || (code >= 0x0009 && code <= 0x000d)
    || code === 0x0085
    || code === 0x00a0
    || code === 0x1680
    || (code >= 0x2000 && code <= 0x200a)
    || code === 0x2028
    || code === 0x2029
    || code === 0x202f
    || code === 0x205f
    || code === 0x3000
  );
}

function isInvisibleOrFormat(code: number): boolean {
  return (
    code === 0x00ad
    || code === 0x034f
    || code === 0x061c
    || (code >= 0x115f && code <= 0x1160)
    || (code >= 0x17b4 && code <= 0x17b5)
    || (code >= 0x180b && code <= 0x180f)
    || (code >= 0x200b && code <= 0x200f)
    || (code >= 0x202a && code <= 0x202e)
    || (code >= 0x2060 && code <= 0x206f)
    || code === 0x3164
    || (code >= 0xfe00 && code <= 0xfe0f)
    || code === 0xfeff
    || code === 0xffa0
    || (code >= 0xfff0 && code <= 0xffff)
    || (code >= 0xe0000 && code <= 0xe01ef)
    || (code >= 0xfdd0 && code <= 0xfdef)
    || (code & 0xfffe) === 0xfffe
  );
}

function isDisallowedOriginDot(code: number): boolean {
  return code === 0x3002 || code === 0xff0e || code === 0xff61;
}

function hasAllowedOriginCharsAndBytes(value: string): boolean {
  let utf8Bytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    let code: number;
    if (unit >= 0xd800 && unit <= 0xdbff) {
      if (index + 1 >= value.length) return false;
      const low = value.charCodeAt(index + 1);
      if (low < 0xdc00 || low > 0xdfff) return false;
      code = 0x10000 + ((unit - 0xd800) << 10) + (low - 0xdc00);
      index += 1;
      utf8Bytes += 4;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return false;
    } else {
      code = unit;
      utf8Bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : 3;
    }
    if (utf8Bytes > MAX_ORIGIN_BYTES) return false;
    if (
      isControlChar(code)
      || isWhitespaceChar(code)
      || isInvisibleOrFormat(code)
      || isDisallowedOriginDot(code)
    ) {
      return false;
    }
  }
  return true;
}

function matchesDomain(hostname: string, domain: string): boolean {
  const host = hostname.replace(/\.+$/, '').toLowerCase();
  return host === domain || host.endsWith(`.${domain}`);
}

function isLocalForbiddenHost(hostname: string): boolean {
  return LOCAL_FORBIDDEN_DOMAINS.some((domain) => matchesDomain(hostname, domain));
}

function isForbiddenCompanyHost(hostname: string): boolean {
  return isLocalForbiddenHost(hostname) || matchesDomain(hostname, NANO_PUBLIC_SITE);
}

function isIpv4Literal(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  return parts.every((part) => IPV4_OCTET_RE.test(part) && Number(part) <= 255);
}

function isValidDomainHostname(hostname: string): boolean {
  if (
    hostname.length === 0
    || hostname.length > MAX_HOSTNAME_LENGTH
    || hostname.startsWith('.')
    || hostname.endsWith('.')
    || hostname.includes('[')
    || hostname.includes(']')
    || hostname.includes(':')
    || isIpv4Literal(hostname)
  ) {
    return false;
  }
  const labels = hostname.split('.');
  if (labels.length < 1) return false;
  for (const label of labels) {
    if (label.length === 0 || label.length > MAX_DNS_LABEL_LENGTH || !DNS_LABEL_RE.test(label)) {
      return false;
    }
  }
  const lastLabel = labels[labels.length - 1];
  // Reject all-numeric last labels (such as IPv4 literals or non-canonical numeric shorthands).
  return lastLabel !== undefined && !ALL_DIGITS_RE.test(lastLabel);
}

/**
 * Checks whether `value` is already a canonical `https://` DNS origin string
 * as validated, stored and returned by the host (lowercase scheme, ASCII DNS
 * host, no path/query/fragment, no credentials, no trailing slash, no default
 * `:443`, within 512 UTF-8 bytes, no IP literals, no internal/localhost hosts
 * and no public `nanoagents.ru` origin).
 */
export function isCanonicalCompanyOrigin(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const parsed = parseCompanyServerOrigin(value);
  return parsed.ok && parsed.origin === value;
}

/**
 * Strictly parses and normalizes a user-entered company server address into a
 * canonical `https://` DNS origin matching Rust `validate_company_origin`.
 * Accepts internal/local DNS names (including single-label hostnames and
 * `.local`/`.internal` domains) and explicit non-zero ports. Rejects missing
 * `https://`, credentials, paths beyond one optional trailing `/`, queries,
 * fragments, backslashes, percent-encoding, whitespace, control/invisible
 * characters, fullwidth/ideographic dots, IPv4/IPv6 literals, malformed ports,
 * numeric shorthands, internal/localhost hosts, public `nanoagents.ru` and
 * inputs exceeding 512 UTF-8 bytes.
 */
export function parseCompanyServerOrigin(raw: string): CompanyOriginParseResult {
  if (typeof raw !== 'string') return { ok: false, reason: 'invalid-address' };
  if (raw.length === 0) return { ok: false, reason: 'empty' };
  if (!hasAllowedOriginCharsAndBytes(raw)) return { ok: false, reason: 'invalid-address' };

  if (!/^https:\/\//i.test(raw)) {
    return { ok: false, reason: 'https-required' };
  }

  const afterScheme = raw.slice('https://'.length);
  if (afterScheme.length === 0) return { ok: false, reason: 'invalid-address' };
  if (afterScheme.includes('@')) return { ok: false, reason: 'credentials-not-allowed' };
  if (afterScheme.includes('\\') || afterScheme.includes('?') || afterScheme.includes('#')) {
    return { ok: false, reason: 'origin-only' };
  }

  const authority = afterScheme.endsWith('/') ? afterScheme.slice(0, -1) : afterScheme;
  if (authority.length === 0) return { ok: false, reason: 'invalid-address' };
  if (authority.includes('/')) return { ok: false, reason: 'origin-only' };
  if (authority.includes('%') || authority.includes('[') || authority.includes(']')) {
    return { ok: false, reason: 'invalid-address' };
  }

  const colonIndex = authority.indexOf(':');
  let rawHost: string;
  let rawPort: string | undefined;
  if (colonIndex !== -1) {
    if (authority.indexOf(':', colonIndex + 1) !== -1) return { ok: false, reason: 'invalid-address' };
    rawHost = authority.slice(0, colonIndex);
    rawPort = authority.slice(colonIndex + 1);
  } else {
    rawHost = authority;
  }

  if (rawHost.length === 0 || rawHost.startsWith('.') || rawHost.endsWith('.') || rawHost.includes('..')) {
    return { ok: false, reason: 'invalid-address' };
  }
  let parsedPort: number | undefined;
  if (rawPort !== undefined) {
    if (!PORT_RE.test(rawPort)) return { ok: false, reason: 'invalid-address' };
    const portNumber = Number(rawPort);
    if (!Number.isSafeInteger(portNumber) || portNumber < 1 || portNumber > 65535) {
      return { ok: false, reason: 'invalid-address' };
    }
    parsedPort = portNumber;
  }

  let url: URL;
  try {
    url = new URL(`https://${authority}`);
  } catch {
    return { ok: false, reason: 'invalid-address' };
  }

  if (
    url.protocol !== 'https:'
    || url.username !== ''
    || url.password !== ''
    || url.pathname !== '/'
    || url.search !== ''
    || url.hash !== ''
  ) {
    return { ok: false, reason: 'invalid-address' };
  }

  const hostname = url.hostname;
  if (!isValidDomainHostname(hostname)) {
    return { ok: false, reason: 'invalid-address' };
  }

  if (isLocalForbiddenHost(hostname)) {
    return { ok: false, reason: 'local-address' };
  }

  if (isForbiddenCompanyHost(hostname)) {
    return { ok: false, reason: 'invalid-address' };
  }

  if (parsedPort !== undefined) {
    const urlPort = url.port === '' ? 443 : Number(url.port);
    if (urlPort !== parsedPort) return { ok: false, reason: 'invalid-address' };
  } else if (url.port !== '') {
    return { ok: false, reason: 'invalid-address' };
  }

  const origin = url.origin;
  if (!origin.startsWith('https://') || origin.length > MAX_ORIGIN_BYTES) {
    return { ok: false, reason: 'invalid-address' };
  }

  return { ok: true, origin, normalized: origin !== raw };
}

/** Validates the wire shape of `NanoCompanyStatusV1`, returning a clean copy or `undefined`. */
export function decodeNanoCompanyStatus(value: unknown): NanoCompanyStatusV1 | undefined {
  if (!isRecord(value)) return undefined;
  const { origin, open } = value;
  if (typeof open !== 'boolean') return undefined;
  if (origin === null) {
    // An open company window without a saved origin is an inconsistent status.
    if (open) return undefined;
    return { origin: null, open: false };
  }
  if (!isCanonicalCompanyOrigin(origin)) return undefined;
  return { origin, open };
}

export interface NanoCompanyClient {
  status(): Promise<NanoCompanyStatusV1>;
  save(origin: string, expected: string | null): Promise<NanoCompanyStatusV1>;
  open(expected: string): Promise<NanoCompanyStatusV1>;
  forget(expected: string): Promise<NanoCompanyStatusV1>;
}

export interface NanoCompanyClientOptions {
  readonly remote?: boolean;
}

export function createNanoCompanyClient(
  invoke: HostInvoke = hostInvoke,
  options: NanoCompanyClientOptions = {},
): NanoCompanyClient {
  const remote = options.remote ?? hostRemote;

  async function callStatus(command: string, args?: Record<string, unknown>): Promise<NanoCompanyStatusV1> {
    if (remote) throw new NanoCompanyOperationError('unavailable');
    let answer: unknown;
    try {
      answer = args === undefined ? await invoke<unknown>(command) : await invoke<unknown>(command, args);
    } catch (error) {
      throw nanoCompanyError(error);
    }
    const decoded = decodeNanoCompanyStatus(answer);
    if (!decoded) throw new NanoCompanyOperationError('unknown');
    return decoded;
  }

  return {
    status: () => callStatus(NANO_COMPANY_COMMANDS.status),

    save: (origin, expected) => {
      if (remote) return Promise.reject(new NanoCompanyOperationError('unavailable'));
      const parsed = parseCompanyServerOrigin(origin);
      if (!parsed.ok) return Promise.reject(new NanoCompanyOperationError('invalid-address'));
      if (expected !== null && !isCanonicalCompanyOrigin(expected)) {
        return Promise.reject(new NanoCompanyOperationError('invalid-address'));
      }
      return callStatus(NANO_COMPANY_COMMANDS.save, { origin: parsed.origin, expected });
    },

    open: (expected) => {
      if (remote) return Promise.reject(new NanoCompanyOperationError('unavailable'));
      if (!isCanonicalCompanyOrigin(expected)) {
        return Promise.reject(new NanoCompanyOperationError('invalid-address'));
      }
      return callStatus(NANO_COMPANY_COMMANDS.open, { expected });
    },

    forget: (expected) => {
      if (remote) return Promise.reject(new NanoCompanyOperationError('unavailable'));
      if (!isCanonicalCompanyOrigin(expected)) {
        return Promise.reject(new NanoCompanyOperationError('invalid-address'));
      }
      return callStatus(NANO_COMPANY_COMMANDS.forget, { expected });
    },
  };
}

export const nanoCompanyHost: NanoCompanyClient = createNanoCompanyClient(hostInvoke);
