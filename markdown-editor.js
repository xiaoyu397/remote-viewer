import MarkdownIt from 'markdown-it';
import { CrepeBuilder } from '@milkdown/crepe/builder';
import { blockEdit } from '@milkdown/crepe/feature/block-edit';
import { cursor } from '@milkdown/crepe/feature/cursor';
import { imageBlock } from '@milkdown/crepe/feature/image-block';
import { linkTooltip } from '@milkdown/crepe/feature/link-tooltip';
import { listItem } from '@milkdown/crepe/feature/list-item';
import { placeholder } from '@milkdown/crepe/feature/placeholder';
import { table } from '@milkdown/crepe/feature/table';
import { toolbar } from '@milkdown/crepe/feature/toolbar';
import { commandsCtx, editorViewCtx, editorViewOptionsCtx } from '@milkdown/kit/core';
import { toggleLinkCommand } from '@milkdown/kit/component/link-tooltip';
import { undoCommand, redoCommand } from '@milkdown/kit/plugin/history';
import { uploadConfig } from '@milkdown/kit/plugin/upload';
import {
  headingSchema, paragraphSchema, setBlockTypeCommand,
  toggleStrongCommand, toggleEmphasisCommand, toggleInlineCodeCommand,
} from '@milkdown/kit/preset/commonmark';
import { toggleStrikethroughCommand } from '@milkdown/kit/preset/gfm';
import './markdown-editor.css';

const sourceParser = new MarkdownIt({ html: true });

// A document editor cannot faithfully round-trip every Markdown extension.
// Keep these files in the source editor instead of silently changing their meaning.
export function needsSourceMode(value) {
  const source = String(value).replace(/^\uFEFF/, '');
  if (/^(?:---|\+\+\+)\s*\r?\n/.test(source)) return '此文件包含文档头信息，请使用源码模式保留原始格式。';
  const environment = {};
  const tokens = sourceParser.parse(source, environment);
  if (environment.references && Object.keys(environment.references).length) {
    return '此文件包含引用式链接定义，请使用源码模式保留引用结构。';
  }
  let reason = '';
  function inspect(items) {
    for (const token of items) {
      if (token.type === 'html_inline' || token.type === 'html_block') {
        reason = '此文件包含 HTML，请使用源码模式保留标签与属性。';
      }
      if (token.type === 'text' && /\[\^[^\]]+\]|\[\[[^\]]+\]\]|\$[^$\n]+\$/.test(token.content)) {
        reason ||= '此文件包含脚注、双链或公式等扩展语法，请使用源码模式保留内容。';
      }
      if (token.type === 'inline' && /(?:^|\n)\s*(?:::{2,}|\$\$|:\s+)|\{[.#][^}]+\}\s*$/.test(token.content)) {
        reason ||= '此文件包含扩展块或自定义属性，请使用源码模式保留内容。';
      }
      if (token.type === 'fence' && /\s/.test(token.info.trim())) {
        reason ||= '代码块包含额外元信息，请使用源码模式保留这些设置。';
      }
      if (token.type === 'image' && /^(?:\d+\.\d+|.*\|\d+\.\d{2})$/.test(token.content)) {
        reason ||= '此文件的图片说明可能与编辑器缩放语法冲突，请使用源码模式保留说明。';
      }
      if (token.children) inspect(token.children);
    }
  }
  inspect(tokens);
  return reason;
}

// Resolve only the displayed resource. The ProseMirror node retains its original
// relative src, so saving never bakes Remote Viewer's URL into the Markdown file.
function displayUrl(value, fileUrl, link = false) {
  const reference = String(value || '').trim();
  if (!reference) return '';
  try {
    const documentUrl = new URL(fileUrl, location.href);
    const marker = documentUrl.pathname.indexOf('/model/');
    const prefix = marker < 0 ? '/model' : documentUrl.pathname.slice(0, marker + 6);
    const pathname = marker < 0 ? documentUrl.pathname : documentUrl.pathname.slice(marker + 6);
    const absolute = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(reference);
    const url = new URL(reference, documentUrl.origin + pathname);
    if (link && url.protocol === 'mailto:') return url.href;
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    return absolute ? url.href : prefix + url.pathname + url.search + url.hash;
  } catch { return ''; }
}

function createFormatBar(editor, content) {
  const bar = document.createElement('div');
  bar.className = 'markdown-format-bar';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Markdown 格式');
  const select = document.createElement('select');
  select.setAttribute('aria-label', '段落样式');
  for (const [value, label] of [['0', '正文'], ['1', '一级标题'], ['2', '二级标题'], ['3', '三级标题'], ['4', '四级标题'], ['5', '五级标题'], ['6', '六级标题']]) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    select.append(option);
  }
  select.addEventListener('change', () => {
    editor.editor.action(ctx => {
      const level = Number(select.value);
      ctx.get(commandsCtx).call(setBlockTypeCommand.key, {
        nodeType: level ? headingSchema.type(ctx) : paragraphSchema.type(ctx),
        attrs: level ? { level } : {},
      });
      ctx.get(editorViewCtx).focus();
    });
  });
  bar.append(select);

  for (const [text, label, command, mark] of [
    ['B', '加粗 (Ctrl / ⌘ B)', toggleStrongCommand, 'strong'],
    ['I', '斜体 (Ctrl / ⌘ I)', toggleEmphasisCommand, 'emphasis'],
    ['S', '删除线', toggleStrikethroughCommand, 'strike_through'],
    ['<>', '行内代码', toggleInlineCodeCommand, 'inlineCode'],
    ['链接', '插入或编辑链接', toggleLinkCommand, 'link'],
    ['↶', '撤销 (Ctrl / ⌘ Z)', undoCommand],
    ['↷', '重做 (Ctrl / ⌘ Shift Z)', redoCommand],
  ]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = text;
    button.title = label;
    button.setAttribute('aria-label', label);
    if (mark) {
      button.dataset.mark = mark;
      button.setAttribute('aria-pressed', 'false');
    }
    button.addEventListener('mousedown', event => event.preventDefault());
    button.addEventListener('click', () => {
      editor.editor.action(ctx => {
        const view = ctx.get(editorViewCtx);
        if (command === toggleInlineCodeCommand && view.state.selection.empty) {
          const { state } = view;
          const type = state.schema.marks.inlineCode;
          const active = type.isInSet(state.storedMarks || state.selection.$from.marks());
          view.dispatch(active ? state.tr.removeStoredMark(type) : state.tr.addStoredMark(type.create()));
        } else ctx.get(commandsCtx).call(command.key);
        // Link editing deliberately puts focus in its URL input.
        if (command !== toggleLinkCommand) ctx.get(editorViewCtx).focus();
      });
    });
    bar.append(button);
  }
  const tip = document.createElement('span');
  tip.className = 'markdown-format-tip';
  tip.textContent = '输入 / 插入内容';
  bar.append(tip);
  content.before(bar);

  function update() {
    editor.editor.action(ctx => {
      const { state } = ctx.get(editorViewCtx);
      const { $from, from, to, empty } = state.selection;
      select.value = $from.parent.type.name === 'heading' ? String($from.parent.attrs.level) : '0';
      for (const button of bar.querySelectorAll('[data-mark]')) {
        const type = state.schema.marks[button.dataset.mark];
        const active = type && (empty
          ? Boolean(type.isInSet(state.storedMarks || $from.marks()))
          : state.doc.rangeHasMark(from, to, type));
        button.setAttribute('aria-pressed', String(Boolean(active)));
      }
    });
  }
  return { element: bar, update };
}

export async function createMarkdownEditor(host, { value = '', fileUrl, onChange = () => {} }) {
  const reason = needsSourceMode(value);
  if (reason) throw new Error(reason);
  const content = document.createElement('div');
  content.className = 'markdown-document';
  host.classList.add('markdown-editor-host');
  host.append(content);
  const editor = new CrepeBuilder({ root: content, defaultValue: value })
    .addFeature(cursor, { virtual: false })
    .addFeature(listItem)
    .addFeature(linkTooltip, {
      inputPlaceholder: '输入链接或相对路径',
      editButton: '编辑', removeButton: '移除', confirmButton: '确定', linkIcon: '复制',
    })
    .addFeature(imageBlock, {
      proxyDomURL: src => displayUrl(src, fileUrl),
      // There is no image upload endpoint: never serialize temporary blob URLs.
      onUpload: async () => '',
      inlineUploadButton: '', blockUploadButton: '',
      inlineUploadPlaceholderText: '输入图片链接或相对路径',
      blockUploadPlaceholderText: '输入图片链接或相对路径',
      blockCaptionPlaceholderText: '图片说明',
      inlineConfirmButton: '确定', blockConfirmButton: '确定',
    })
    .addFeature(table)
    .addFeature(blockEdit, {
      textGroup: {
        label: '文本', text: { label: '正文' },
        h1: { label: '一级标题' }, h2: { label: '二级标题' }, h3: { label: '三级标题' },
        h4: { label: '四级标题' }, h5: { label: '五级标题' }, h6: { label: '六级标题' },
        quote: { label: '引用' }, divider: { label: '分隔线' },
      },
      listGroup: {
        label: '列表', bulletList: { label: '无序列表' },
        orderedList: { label: '有序列表' }, taskList: { label: '待办事项' },
      },
      advancedGroup: {
        label: '插入', image: { label: '图片链接' },
        codeBlock: { label: '代码块' }, table: { label: '表格' }, math: null,
      },
    })
    .addFeature(toolbar, {
      boldLabel: '加粗', italicLabel: '斜体', strikethroughLabel: '删除线',
      codeLabel: '行内代码', linkLabel: '链接',
    })
    .addFeature(placeholder, { text: '输入文字，或输入 / 插入标题、列表、表格…', mode: 'block' });

  editor.editor.config(ctx => {
    ctx.update(uploadConfig.key, config => ({ ...config, uploader: async () => [] }));
    ctx.update(editorViewOptionsCtx, options => ({
      ...options,
      attributes: { ...options.attributes, 'aria-label': 'Markdown 文档编辑区', 'aria-multiline': 'true', role: 'textbox', spellcheck: 'false' },
    }));
  });

  let active = false;
  let initialDocument;
  let lastValue = value;
  let formatBar;
  const getValue = () => editor.editor.action(ctx => {
    const doc = ctx.get(editorViewCtx).state.doc;
    // Visiting the editor, switching modes, or undoing every edit preserves the
    // original whitespace, list markers, BOM and line endings byte-for-byte.
    return doc.eq(initialDocument) ? value : editor.getMarkdown();
  });
  editor.on(listener => {
    listener.markdownUpdated(() => {
      if (!active) return;
      const markdown = getValue();
      if (markdown === lastValue) return;
      lastValue = markdown;
      onChange(markdown);
    });
    listener.selectionUpdated(() => { if (active) formatBar?.update(); });
    listener.updated(() => { if (active) formatBar?.update(); });
  });

  const handleLink = event => {
    const link = event.target.closest?.('a');
    if (!link || !host.contains(link)) return;
    if (link.classList.contains('link-display')) {
      const url = displayUrl(link.textContent, fileUrl, true);
      if (url) link.setAttribute('href', url);
      else event.preventDefault();
    } else if (link.closest('.ProseMirror')) event.preventDefault();
  };
  host.addEventListener('click', handleLink, true);

  try {
    await editor.create();
    initialDocument = editor.editor.action(ctx => ctx.get(editorViewCtx).state.doc);
    formatBar = createFormatBar(editor, content);
    formatBar.update();
    active = true;
  } catch (error) {
    host.removeEventListener('click', handleLink, true);
    await editor.destroy().catch(() => {});
    content.remove();
    host.classList.remove('markdown-editor-host');
    throw error;
  }

  return {
    getValue,
    focus() { if (active) editor.editor.action(ctx => ctx.get(editorViewCtx).focus()); },
    async destroy() {
      if (!active) return;
      active = false;
      host.removeEventListener('click', handleLink, true);
      try { await editor.destroy(); }
      finally {
        formatBar.element.remove();
        content.remove();
        host.classList.remove('markdown-editor-host');
      }
    },
  };
}
