import { readyHarnesses } from '../catalogFake';
import { LAB_BASE_TIME, MINUTE, seededIso } from '../labClock';
import { labUuid } from '../labRandom';
import type { LabProject } from '../labState';
import { TranscriptBuilder } from '../transcriptBuilder';
import { sessionRecord, type LabSeed } from './seedTypes';

/**
 * Sidebar pagination fixture: projects with more than one page of chats,
 * exactly one page and fewer than one page, so "Show more" can be exercised
 * with independent counters per project.
 */
const PROJECTS = {
  chats: labUuid('many:project:chats'),
  alpha: labUuid('many:project:alpha'),
  beta: labUuid('many:project:beta'),
  empty: labUuid('many:project:two'),
  exact: labUuid('many:project:five'),
} as const;

const THEMES = [
  'Release checklist review',
  'Flaky login test',
  'Cache invalidation notes',
  'Migration rollback plan',
  'Sidebar scroll performance',
  'Search ranking experiment',
  'Billing webhook retries',
  'Draft changelog polish',
  'Import validation errors',
  'Desktop updater smoke test',
  'Background task cleanup',
  'Locale catalog check',
];

function chat(workspaceId: string, name: string, index: number, ageMinutes: number, harness: 'pi' | 'codex' = 'pi'): LabSeed['sessions'][number] {
  const id = labUuid(`many:session:${name}:${index}`);
  const start = LAB_BASE_TIME - ageMinutes * MINUTE;
  const transcript = new TranscriptBuilder(harness, `many-${name}-${index}`, start)
    .user(`Test chat ${index + 1}: ${THEMES[index % THEMES.length]}.`)
    .assistant(`Reply for ${name} chat ${index + 1}. This session exists to check sidebar pagination.`);
  return sessionRecord({
    id,
    workspaceId,
    harness,
    title: `${String(index + 1).padStart(2, '0')} · ${THEMES[index % THEMES.length]}`,
    blocks: transcript.build(),
    updatedAt: transcript.lastInstant(),
    model: harness === 'codex'
      ? { id: 'codex-lab-mini', provider: 'openai-lab', name: 'Codex Lab Mini' }
      : { id: 'claude-lab-sonnet', provider: 'anthropic-lab', name: 'Claude Lab Sonnet' },
  });
}

function project(id: string, name: string, displayPath: string, patch: Partial<LabProject> = {}): LabProject {
  return {
    id, name, displayPath, agentKind: 'pi', trustState: 'trusted', pinned: false, missing: false, personal: false, ...patch,
  };
}

export function manyChatsSeed(): LabSeed {
  const projects: LabProject[] = [
    project(PROJECTS.chats, 'Chats', '~/.piui-lab/chats', { personal: true }),
    project(PROJECTS.alpha, 'alpha-many', '~/lab/alpha-many', { pinned: true, lastOpenedAt: seededIso(-10 * MINUTE) }),
    project(PROJECTS.beta, 'beta-many', '~/lab/beta-many', { lastOpenedAt: seededIso(-120 * MINUTE) }),
    project(PROJECTS.exact, 'exactly-five', '~/lab/exactly-five'),
    project(PROJECTS.empty, 'two-chats', '~/lab/two-chats'),
  ];
  const sessions: LabSeed['sessions'] = [
    ...Array.from({ length: 7 }, (_, index) => chat(PROJECTS.chats, 'personal', index, 15 + index * 40)),
    ...Array.from({ length: 27 }, (_, index) => chat(PROJECTS.alpha, 'alpha', index, 20 + index * 35, index % 4 === 0 ? 'codex' : 'pi')),
    ...Array.from({ length: 12 }, (_, index) => chat(PROJECTS.beta, 'beta', index, 30 + index * 50)),
    ...Array.from({ length: 5 }, (_, index) => chat(PROJECTS.exact, 'five', index, 45 + index * 25)),
    ...Array.from({ length: 2 }, (_, index) => chat(PROJECTS.empty, 'two', index, 60 + index * 30)),
  ];
  return {
    safeMode: false,
    projects,
    harnesses: readyHarnesses(),
    sessions,
    orchestration: [],
    activity: [],
  };
}

/** Extra projects in the default demo so a plain `?lab=demo` shows pagination and sidebar scrolling. */
export function paginationDemoFixture(): { projects: LabProject[]; sessions: LabSeed['sessions'] } {
  const many = labUuid('demo-pagination:project:many');
  const exact = labUuid('demo-pagination:project:five');
  const scroll = [
    { id: labUuid('demo-scroll:project:one'), name: 'scroll-test', chats: 5 },
    { id: labUuid('demo-scroll:project:two'), name: 'scroll-test-2', chats: 5 },
    { id: labUuid('demo-scroll:project:three'), name: 'scroll-test-3', chats: 5 },
    { id: labUuid('demo-scroll:project:long'), name: 'scroll-long', chats: 13 },
  ];
  return {
    projects: [
      project(many, 'pagination-test', '~/lab/pagination-test', { pinned: false, lastOpenedAt: seededIso(-25 * MINUTE) }),
      project(exact, 'five-chats', '~/lab/five-chats', { lastOpenedAt: seededIso(-3 * 60 * MINUTE) }),
      ...scroll.map((item, index) =>
        project(item.id, item.name, `~/lab/${item.name}`, { lastOpenedAt: seededIso(-(4 + index) * 60 * MINUTE) }),
      ),
    ],
    sessions: [
      ...Array.from({ length: 13 }, (_, index) => chat(many, 'demo-many', index, 5 + index * 25)),
      ...Array.from({ length: 5 }, (_, index) => chat(exact, 'demo-five', index, 10 + index * 30)),
      ...scroll.flatMap((item) =>
        Array.from({ length: item.chats }, (_, index) => chat(item.id, `demo-${item.name}`, index, index * 65 + 15)),
      ),
    ],
  };
}
