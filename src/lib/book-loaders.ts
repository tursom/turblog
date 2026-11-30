import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { glob } from 'astro/loaders';
import type { Loader, LoaderContext, ParseDataOptions } from 'astro/loaders';

const BOOKS_BASE = './src/content/books';
const LOADER_VERSION = '2';

type NovelSection = 'chapters' | 'outline' | 'world';

const SECTION_CONFIG: Record<
  NovelSection,
  { order: number; volumeTitle: string; unitType: 'chapter' | 'supplement' }
> = {
  chapters: { order: 0, volumeTitle: '正文', unitType: 'chapter' },
  outline: { order: 1, volumeTitle: '卷宗与大纲', unitType: 'supplement' },
  world: { order: 2, volumeTitle: '世界观与设定', unitType: 'supplement' },
};

const WORLD_FILE_ORDER = new Map([
  ['characters.md', 0],
  ['factions_and_tech.md', 1],
  ['glossary.md', 2],
]);

interface EntryLocation {
  bookDir: string;
  section: NovelSection;
  fileName: string;
  stem: string;
}

function isNovelSection(value: string): value is NovelSection {
  return value === 'chapters' || value === 'outline' || value === 'world';
}

function parseEntryLocation(entry: string): EntryLocation | null {
  const parts = entry.replaceAll('\\', '/').split('/');
  if (parts.length !== 3) return null;
  const [bookDir, section, fileName] = parts;
  if (!bookDir || !isNovelSection(section) || !fileName) return null;
  return {
    bookDir,
    section,
    fileName,
    stem: basename(fileName, extname(fileName)),
  };
}

function shortHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 8);
}

function toAsciiKebab(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function deriveUnitSlug(section: NovelSection, stem: string): string {
  if (section === 'chapters') {
    const numbered = stem.match(/^(\d+)(?:[_-\s].*)?$/);
    if (numbered) {
      const padded = String(Number(numbered[1])).padStart(2, '0');
      return `chapter-${padded}`;
    }
    const kebab = toAsciiKebab(stem);
    return kebab ? `chapter-${kebab}` : `chapter-${shortHash(stem)}`;
  }

  const kebab = toAsciiKebab(stem);
  return kebab ? `${section}-${kebab}` : `${section}-${shortHash(stem)}`;
}

function stripFrontmatter(raw: string): string {
  return raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
}

function extractLeadingH1(body: string): { title: string | null; bodyWithoutH1: string } {
  const match = body.match(/^(?:\s*\r?\n)*#\s+(.+?)\s*(?:\r?\n|$)/);
  if (!match) return { title: null, bodyWithoutH1: body };
  return {
    title: match[1].trim(),
    bodyWithoutH1: body.slice(match[0].length).replace(/^(?:\r?\n)+/, ''),
  };
}

function fallbackUnitTitle(section: NovelSection, stem: string): string {
  if (section === 'chapters') {
    const numbered = stem.match(/^(\d+)[_-\s]+(.+)$/);
    if (numbered) {
      return `第 ${Number(numbered[1])} 章 ${numbered[2].replaceAll('_', ' ').trim()}`;
    }
  }
  return stem.replaceAll('_', ' ').trim() || stem;
}

function leadingNumber(name: string): number | null {
  const match = name.match(/^(\d+)/);
  return match ? Number(match[1]) : null;
}

function compareSectionFiles(section: NovelSection, leftName: string, rightName: string): number {
  if (section === 'world') {
    const leftRank = WORLD_FILE_ORDER.get(leftName) ?? Number.MAX_SAFE_INTEGER;
    const rightRank = WORLD_FILE_ORDER.get(rightName) ?? Number.MAX_SAFE_INTEGER;
    if (leftRank !== rightRank) return leftRank - rightRank;
  }

  if (section === 'chapters') {
    const leftNum = leadingNumber(leftName);
    const rightNum = leadingNumber(rightName);
    if (leftNum !== null && rightNum !== null && leftNum !== rightNum) return leftNum - rightNum;
    if (leftNum !== null && rightNum === null) return -1;
    if (leftNum === null && rightNum !== null) return 1;
  }

  return leftName.localeCompare(rightName, 'zh-CN', { numeric: true });
}

async function listMarkdownFiles(directory: string): Promise<string[]> {
  try {
    const entries = await readdir(directory, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

async function scanBookStructure(bookDirectory: string): Promise<{
  chapterCount: number;
  volumeCount: number;
}> {
  const counts = await Promise.all(
    (['chapters', 'outline', 'world'] as const).map(async (section) => ({
      section,
      files: await listMarkdownFiles(join(bookDirectory, section)),
    })),
  );
  const chapterCount = counts.reduce((sum, item) => sum + item.files.length, 0);
  const volumeCount = counts.filter((item) => item.files.length > 0).length;
  return { chapterCount: Math.max(1, chapterCount), volumeCount };
}

function hasExplicitField(rawBookMarkdown: string, fieldName: string): boolean {
  const frontmatterMatch = rawBookMarkdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!frontmatterMatch) return false;
  return new RegExp(`^${fieldName}\\s*:`, 'm').test(frontmatterMatch[1]);
}

function parseSourceLocation(
  sourcePath: unknown,
): { section: NovelSection; fileName: string } | null {
  if (typeof sourcePath !== 'string') return null;
  const parts = sourcePath.split('/');
  if (parts.length !== 2) return null;
  const [section, fileName] = parts;
  if (!isNovelSection(section) || !fileName) return null;
  return { section, fileName };
}

export function booksLoader(): Loader {
  const baseLoader = glob({ pattern: '*/book.md', base: BOOKS_BASE });

  return {
    name: 'turblog-books-loader',
    async load(context: LoaderContext) {
      const autoCountBooks = new Set<string>();
      const rootDir = fileURLToPath(context.config.root);

      const wrappedContext: LoaderContext = {
        ...context,
        async parseData<TData extends Record<string, unknown>>({
          id,
          data,
          filePath,
        }: ParseDataOptions<TData>): Promise<TData> {
          if (filePath && data.chapterCount === undefined) {
            autoCountBooks.add(id);
            const { chapterCount, volumeCount } = await scanBookStructure(dirname(filePath));
            const enriched = {
              ...data,
              chapterCount,
              ...(data.volumeCount === undefined && volumeCount > 1 ? { volumeCount } : {}),
            } as TData;
            return context.parseData({ id, data: enriched, filePath });
          }
          return context.parseData({ id, data, filePath });
        },
      };

      await baseLoader.load(wrappedContext);

      for (const [id, entry] of context.store.entries()) {
        if (!entry.filePath) continue;
        const absPath = resolve(rootDir, entry.filePath);
        if (!autoCountBooks.has(id)) {
          const raw = await readFile(absPath, 'utf8').catch(() => '');
          if (hasExplicitField(raw, 'chapterCount')) continue;
        }
        const { chapterCount, volumeCount } = await scanBookStructure(dirname(absPath));
        const nextVolumeCount = volumeCount > 1 ? volumeCount : entry.data.volumeCount;
        if (
          entry.data.chapterCount === chapterCount &&
          entry.data.volumeCount === nextVolumeCount
        ) {
          continue;
        }
        const nextData = await context.parseData({
          id,
          data: {
            ...entry.data,
            chapterCount,
            ...(nextVolumeCount !== undefined ? { volumeCount: nextVolumeCount } : {}),
          },
          filePath: absPath,
        });
        context.store.delete(id);
        context.store.set({ ...entry, data: nextData });
      }
    },
  };
}

export function bookChaptersLoader(): Loader {
  const baseLoader = glob({
    pattern: ['*/chapters/*.md', '*/outline/*.md', '*/world/*.md'],
    base: BOOKS_BASE,
    generateId: ({ entry, data }) => {
      if (typeof data.bookSlug === 'string' && typeof data.slug === 'string') {
        return `${data.bookSlug}/${data.slug}`;
      }
      const location = parseEntryLocation(entry);
      if (!location) {
        return entry.replace(/\.md$/i, '');
      }
      const bookSlug = typeof data.bookSlug === 'string' ? data.bookSlug : location.bookDir;
      const slug =
        typeof data.slug === 'string' ? data.slug : deriveUnitSlug(location.section, location.stem);
      return `${bookSlug}/${slug}`;
    },
  });

  return {
    name: 'turblog-book-chapters-loader',
    async load(context: LoaderContext) {
      if (context.meta.get('loaderVersion') !== LOADER_VERSION) {
        context.store.clear();
        context.meta.set('loaderVersion', LOADER_VERSION);
      }
      const rootDir = fileURLToPath(context.config.root);
      const booksRoot = resolve(rootDir, BOOKS_BASE);
      const stripH1Bodies = new Map<string, { bodyWithoutH1: string; filePath: string }>();

      const wrappedContext: LoaderContext = {
        ...context,
        async parseData<TData extends Record<string, unknown>>({
          id,
          data,
          filePath,
        }: ParseDataOptions<TData>): Promise<TData> {
          const hasAllRequired =
            typeof data.bookSlug === 'string' &&
            typeof data.slug === 'string' &&
            typeof data.title === 'string' &&
            typeof data.chapterNumber === 'number' &&
            typeof data.sourcePath === 'string';

          if (hasAllRequired || !filePath) {
            return context.parseData({ id, data, filePath });
          }

          const relFromBooks = resolve(filePath)
            .slice(booksRoot.length)
            .replace(/^[/\\]+/, '');
          const location = parseEntryLocation(relFromBooks);
          if (!location) {
            return context.parseData({ id, data, filePath });
          }

          const raw = await readFile(filePath, 'utf8');
          const body = stripFrontmatter(raw);
          const { title: headingTitle, bodyWithoutH1 } = extractLeadingH1(body);
          const sectionMeta = SECTION_CONFIG[location.section];

          if (typeof data.title !== 'string' && headingTitle) {
            stripH1Bodies.set(id, { bodyWithoutH1, filePath });
          }

          const enriched = {
            ...data,
            bookSlug: typeof data.bookSlug === 'string' ? data.bookSlug : location.bookDir,
            slug:
              typeof data.slug === 'string'
                ? data.slug
                : deriveUnitSlug(location.section, location.stem),
            title:
              typeof data.title === 'string'
                ? data.title
                : (headingTitle ?? fallbackUnitTitle(location.section, location.stem)),
            chapterNumber: typeof data.chapterNumber === 'number' ? data.chapterNumber : 1,
            sourcePath:
              typeof data.sourcePath === 'string'
                ? data.sourcePath
                : `${location.section}/${location.fileName}`,
            volumeNumber:
              typeof data.volumeNumber === 'number' ? data.volumeNumber : sectionMeta.order + 1,
            volumeTitle:
              typeof data.volumeTitle === 'string' ? data.volumeTitle : sectionMeta.volumeTitle,
            volumeUnitNumber: typeof data.volumeUnitNumber === 'number' ? data.volumeUnitNumber : 1,
            unitType: typeof data.unitType === 'string' ? data.unitType : sectionMeta.unitType,
          } as TData;

          return context.parseData({ id, data: enriched, filePath });
        },
      };

      await baseLoader.load(wrappedContext);

      for (const [id, info] of stripH1Bodies) {
        const entry = context.store.get(id);
        if (!entry) continue;
        const rendered = await context.renderMarkdown(info.bodyWithoutH1, {
          fileURL: pathToFileURL(info.filePath),
        });
        context.store.delete(id);
        context.store.set({
          ...entry,
          body: info.bodyWithoutH1,
          rendered,
        });
      }

      const entriesByBook = new Map<
        string,
        Array<{ id: string; entry: ReturnType<LoaderContext['store']['entries']>[number][1] }>
      >();
      for (const [id, entry] of context.store.entries()) {
        const bookSlug = String(entry.data.bookSlug ?? '');
        if (!bookSlug) continue;
        const list = entriesByBook.get(bookSlug);
        if (list) list.push({ id, entry });
        else entriesByBook.set(bookSlug, [{ id, entry }]);
      }

      for (const items of entriesByBook.values()) {
        const novelEntries = items
          .map((item) => ({
            ...item,
            loc: parseSourceLocation(item.entry.data.sourcePath),
          }))
          .filter(
            (item): item is typeof item & { loc: NonNullable<typeof item.loc> } =>
              item.loc !== null,
          );

        if (novelEntries.length === 0) continue;

        novelEntries.sort((a, b) => {
          const orderDiff =
            SECTION_CONFIG[a.loc.section].order - SECTION_CONFIG[b.loc.section].order;
          if (orderDiff !== 0) return orderDiff;
          return compareSectionFiles(a.loc.section, a.loc.fileName, b.loc.fileName);
        });

        const activeSections: NovelSection[] = [];
        for (const item of novelEntries) {
          if (!activeSections.includes(item.loc.section)) {
            activeSections.push(item.loc.section);
          }
        }
        const sectionUnitCounters = new Map<NovelSection, number>();

        for (let index = 0; index < novelEntries.length; index += 1) {
          const { id, entry, loc } = novelEntries[index];
          const sectionMeta = SECTION_CONFIG[loc.section];
          const chapterNumber = index + 1;
          const volumeNumber = activeSections.indexOf(loc.section) + 1;
          const volumeUnitNumber = (sectionUnitCounters.get(loc.section) ?? 0) + 1;
          sectionUnitCounters.set(loc.section, volumeUnitNumber);

          if (
            entry.data.chapterNumber === chapterNumber &&
            entry.data.volumeNumber === volumeNumber &&
            entry.data.volumeTitle === sectionMeta.volumeTitle &&
            entry.data.volumeUnitNumber === volumeUnitNumber &&
            entry.data.unitType === sectionMeta.unitType
          ) {
            continue;
          }

          const absPath = entry.filePath ? resolve(rootDir, entry.filePath) : undefined;
          const nextData = await context.parseData({
            id,
            data: {
              ...entry.data,
              chapterNumber,
              volumeNumber,
              volumeTitle: sectionMeta.volumeTitle,
              volumeUnitNumber,
              unitType: sectionMeta.unitType,
            },
            filePath: absPath,
          });
          context.store.delete(id);
          context.store.set({ ...entry, data: nextData });
        }
      }
    },
  };
}
