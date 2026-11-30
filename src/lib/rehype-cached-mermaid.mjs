import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CACHE_PATH = join(dirname(fileURLToPath(import.meta.url)), 'mermaid-cache.json');
const nonWhitespacePattern = /\w/;

/** @type {Record<string, unknown> | null} */
let cacheMemory = null;

/** @returns {Record<string, unknown>} */
function loadCache() {
  if (cacheMemory) return cacheMemory;
  /** @type {Record<string, unknown>} */
  let loaded = Object.create(null);
  if (existsSync(CACHE_PATH)) {
    try {
      const parsed = JSON.parse(readFileSync(CACHE_PATH, 'utf8'));
      if (parsed && typeof parsed === 'object') loaded = parsed;
    } catch {
      loaded = Object.create(null);
    }
  }
  cacheMemory = loaded;
  return loaded;
}

/** @param {Record<string, unknown>} cache */
function saveCache(cache) {
  const sorted = Object.fromEntries(
    Object.entries(cache).sort(([left], [right]) => left.localeCompare(right)),
  );
  writeFileSync(CACHE_PATH, `${JSON.stringify(sorted, null, 2)}\n`);
}

/**
 * @template T
 * @param {T} node
 * @returns {T}
 */
function cloneNode(node) {
  return JSON.parse(JSON.stringify(node));
}

/**
 * @param {any} node
 * @param {string} target
 * @returns {boolean}
 */
function hasClass(node, target) {
  const className = node?.properties?.className;
  if (typeof className === 'string') return className.split(/\s+/).includes(target);
  return Array.isArray(className) && className.includes(target);
}

/**
 * @param {any} node
 * @returns {string}
 */
function extractText(node) {
  if (!node) return '';
  if (node.type === 'text') return String(node.value ?? '');
  if (node.type === 'element' && node.tagName === 'br') return '\n';
  if (!Array.isArray(node.children)) return '';
  return node.children.map(extractText).join('');
}

/**
 * @param {any} node
 * @param {any} parent
 * @param {Array<{ diagram: string; key: string; pre: any; parent: any; code: any }>} instances
 */
function collectMermaidInstances(node, parent, instances) {
  if (!node || !Array.isArray(node.children)) return;
  if (node.type === 'element' && node.tagName === 'pre' && parent) {
    const code = node.children.find(
      (/** @type {any} */ child) =>
        child.type === 'element' && child.tagName === 'code' && hasClass(child, 'language-mermaid'),
    );
    if (
      code &&
      node.children.every(
        (/** @type {any} */ child) =>
          child === code || (child.type === 'text' && !nonWhitespacePattern.test(child.value ?? '')),
      )
    ) {
      const diagram = extractText(code);
      instances.push({
        diagram,
        key: createHash('sha256').update(diagram).digest('hex').slice(0, 16),
        pre: node,
        parent,
        code,
      });
      return;
    }
  }
  for (const child of node.children) {
    collectMermaidInstances(child, node, instances);
  }
}

/**
 * Rewrites Mermaid code blocks from a pre-rendered SVG cache so Docker/CI
 * builds do not need Chromium unless an uncached diagram is encountered.
 *
 * @param {{ strategy?: string; dark?: boolean; colorScheme?: 'light' | 'dark' }} [options]
 */
export default function rehypeCachedMermaid(options = {}) {
  const mermaidOptions = {
    strategy: 'img-svg',
    dark: true,
    colorScheme: 'light',
    ...options,
  };
  /** @type {((ast: any, file: any, next?: any) => Promise<unknown> | unknown) | null} */
  let fallbackTransformer = null;

  /**
   * @param {any} ast
   * @param {any} file
   */
  return async (ast, file) => {
    /** @type {Array<{ diagram: string; key: string; pre: any; parent: any; code: any }>} */
    const instances = [];
    collectMermaidInstances(ast, null, instances);
    if (instances.length === 0) return;

    const cache = loadCache();
    /** @type {typeof instances} */
    const misses = [];

    for (const instance of instances) {
      const cached = cache[instance.key];
      if (cached) {
        const index = instance.parent.children.indexOf(instance.pre);
        if (index !== -1) {
          instance.parent.children[index] = cloneNode(cached);
          continue;
        }
      }
      misses.push(instance);
    }

    if (misses.length === 0) return;

    const miniAst = {
      type: 'root',
      children: misses.map((miss) => ({
        type: 'element',
        tagName: 'pre',
        properties: {},
        children: [cloneNode(miss.code)],
      })),
    };

    try {
      if (!fallbackTransformer) {
        const { default: rehypeMermaid } = await import('rehype-mermaid');
        const created = rehypeMermaid.call(/** @type {any} */ (undefined), /** @type {any} */ (mermaidOptions));
        if (typeof created === 'function') fallbackTransformer = created;
      }
      if (!fallbackTransformer) throw new Error('rehype-mermaid returned no transformer');
      await fallbackTransformer(miniAst, file);
      let updated = false;
      misses.forEach((miss, index) => {
        const rendered = miniAst.children[index];
        if (!rendered || rendered.tagName === 'pre') return;
        const parentIndex = miss.parent.children.indexOf(miss.pre);
        if (parentIndex !== -1) {
          miss.parent.children[parentIndex] = rendered;
          cache[miss.key] = cloneNode(rendered);
          updated = true;
        }
      });
      if (updated) saveCache(cache);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.warn(
        `[rehype-cached-mermaid] browser render unavailable, using client fallback: ${reason}`,
      );
      for (const miss of misses) {
        const parentIndex = miss.parent.children.indexOf(miss.pre);
        if (parentIndex !== -1) {
          miss.parent.children[parentIndex] = {
            type: 'element',
            tagName: 'pre',
            properties: { className: ['mermaid'] },
            children: [{ type: 'text', value: miss.diagram }],
          };
        }
      }
    }
  };
}
