import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { load } from 'cheerio';
import config from '../astro.config.mjs';

// Use the same processor and plugins as Astro's content renderer.
assert.ok(config.markdown?.processor);
const processor = await config.markdown.processor.createRenderer(
  /** @type {import('@astrojs/markdown-remark').AstroMarkdownOptions} */ (config.markdown),
);

for (const [source, expected] of [
  ['旗舰**“复仇之魂号”**的青铜舰桥上', '“复仇之魂号”'],
  ['在**《群星》后期人类联邦**的日志里', '《群星》后期人类联邦'],
  ['**“亚空间阴影”（Shadow in the Warp）**早已先行一步', '“亚空间阴影”（Shadow in the Warp）'],
  ['在**灵能军团（Psi Corps）**的协调下', '灵能军团（Psi Corps）'],
  ['这是**加粗**文字', '加粗'],
  ['This is **bold** text.', 'bold'],
]) {
  test(`renders bold text: ${source}`, async () => {
    const { code } = await processor.render(source);
    const $ = load(code);
    assert.equal($('strong').length, 1);
    assert.equal($('strong').text(), expected);
    assert.equal($('p').text(), source.replaceAll('**', ''));
  });
}

test('renders nested emphasis and links inside Chinese bold text', async () => {
  const { code } = await processor.render('这是**“含有*斜体*与[链接](/books/)”**的内容');
  const $ = load(code);
  assert.equal($('strong').text(), '“含有斜体与链接”');
  assert.equal($('strong em').text(), '斜体');
  assert.equal($('strong a').attr('href'), '/books/');
});

test('preserves literal asterisks in escapes, inline code, and fenced code', async () => {
  const { code } = await processor.render(
    '转义\\*\\*“原样”\\*\\*文字，代码`**《原样》**`。' + '\n\n```text\n**“原样”**\n```',
  );
  const $ = load(code);
  assert.equal($('strong').length, 0);
  assert.equal($('p').text(), '转义**“原样”**文字，代码**《原样》**。');
  assert.equal($('p code').text(), '**《原样》**');
  assert.equal($('pre code').text(), '**“原样”**');
});

test('renders all bold markers in the reported book chapter', async () => {
  const source = await readFile(
    new URL('../src/content/books/wh40k-stellaris-novel/chapters/01_秩序烈日.md', import.meta.url),
    'utf8',
  );
  const expected = [...source.matchAll(/\*\*(.+?)\*\*/g)].map((match) => match[1]);
  assert.ok(expected.length > 0);
  const { code } = await processor.render(source);
  const $ = load(code);
  assert.deepEqual(
    $('strong')
      .map((_, node) => $(node).text())
      .get(),
    expected,
  );
  assert.ok(!$('body').text().includes('**'));
});
