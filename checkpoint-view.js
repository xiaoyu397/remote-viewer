import './checkpoint-view.css';

const pageSize = 200;

function element(tag, text, className) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (className) el.className = className;
  return el;
}

function button(text, onClick, className) {
  const el = element('button', text, className);
  el.type = 'button';
  el.onclick = onClick;
  return el;
}

function countLabel(value) {
  try { return BigInt(value).toLocaleString(); } catch { return String(value ?? '—'); }
}

const shapeLabel = shape => '[' + shape.join(', ') + ']';
const pathKey = value => JSON.stringify(value);
const displayValue = value => value === null ? '—' : String(value ?? '—');
const numericValue = value => typeof value === 'boolean' ? Number(value)
  : typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;

function colour(position) {
  const stops = [[68,1,84], [59,82,139], [33,145,140], [94,201,98], [253,231,37]];
  const offset = Math.max(0, Math.min(1, position)) * (stops.length - 1);
  const start = Math.min(Math.floor(offset), stops.length - 2), fraction = offset - start;
  return stops[start].map((value, index) => Math.round(value + (stops[start + 1][index] - value) * fraction));
}

export async function showCheckpoint(file, preview, signal) {
  const section = element('section', undefined, 'tensor-preview');
  section.setAttribute('aria-label', '张量文件预览');
  const toolbar = element('div', undefined, 'tensor-toolbar');
  toolbar.append(element('strong', /\.npz$/i.test(file.name) ? 'NumPy NPZ 数组预览' : '张量预览'));
  const refresh = button('重新读取文件', () => { void load(); });
  toolbar.append(refresh);
  const summary = element('p', '', 'tensor-summary');
  summary.setAttribute('role', 'status');
  const layout = element('div', undefined, 'tensor-layout');
  const browser = element('section', undefined, 'tensor-browser');
  browser.setAttribute('aria-label', '文件内部结构');
  const search = element('input', undefined, 'tensor-search');
  search.type = 'search';
  search.placeholder = '按张量名称筛选';
  search.setAttribute('aria-label', '筛选张量');
  const count = element('p', '', 'tensor-count');
  const tree = element('div', undefined, 'tensor-tree');
  browser.append(search, count, tree);

  const detail = element('section', undefined, 'tensor-detail');
  detail.setAttribute('aria-label', '张量内容');
  const name = element('h3', '选择一个张量', 'tensor-name');
  const metadata = element('p', '', 'tensor-metadata');
  const form = element('form', undefined, 'tensor-slice-form');
  form.hidden = true;
  const fields = element('fieldset');
  fields.append(element('legend', '切片设置'));
  const axesFields = element('div', undefined, 'tensor-fields');
  const fixedFields = element('div', undefined, 'tensor-fields tensor-fixed-fields');
  const windowFields = element('div', undefined, 'tensor-fields');
  const formFooter = element('div', undefined, 'tensor-form-footer');
  const read = element('button', '读取切片', 'tensor-read');
  read.type = 'submit';
  const limit = element('span', '仅按需读取当前窗口，最多 4,096 个值。', 'tensor-hint');
  formFooter.append(read, limit);
  fields.append(axesFields, fixedFields, windowFields, formFooter);
  form.append(fields);
  const message = element('p', '', 'tensor-message');
  message.setAttribute('role', 'status');
  const result = element('div', undefined, 'tensor-result');
  const stats = element('p', '', 'tensor-stats');
  const switches = element('div', undefined, 'tensor-switches');
  switches.setAttribute('aria-label', '显示方式');
  const tableButton = button('数值表格', () => changeView('table'));
  const heatmapButton = button('热力图', () => changeView('heatmap'));
  switches.append(tableButton, heatmapButton);
  const content = element('div', undefined, 'tensor-content');
  result.append(stats, switches, content);
  result.hidden = true;
  detail.append(name, metadata, form, message, result);
  layout.append(browser, detail);
  section.append(toolbar, summary, layout);
  preview.replaceChildren(section);

  let data, selected, rowsByPath = new Map(), selectedKey;
  let listingRequest, sliceRequest, listingEpoch = 0, sliceEpoch = 0;
  let axes = [], fixedIndices = [], axisControls = [], indexControls = [];
  let rowStart, colStart, rowCount, colCount, sliceData, view = 'table';
  const alive = () => !signal?.aborted && section.parentNode === preview;

  function cancelSlice() {
    sliceEpoch++;
    sliceRequest?.abort();
    sliceRequest = null;
    sliceData = null;
    result.hidden = true;
    content.replaceChildren();
    detail.removeAttribute('aria-busy');
    read.disabled = !selected?.previewable;
  }

  function cleanup() {
    listingEpoch++;
    listingRequest?.abort();
    cancelSlice();
  }
  signal?.addEventListener('abort', cleanup, {once:true});
  if (signal?.aborted) { cleanup(); return; }

  function field(labelText, control, parent) {
    const label = element('label', undefined, 'tensor-field');
    label.append(element('span', labelText), control);
    control.setAttribute('aria-label', labelText);
    parent.append(label);
    return control;
  }

  function numberField(label, value, max, parent, disabled = false) {
    const input = element('input');
    input.type = 'number';
    input.min = '0';
    input.max = String(max);
    input.step = '1';
    input.value = String(value);
    input.disabled = disabled;
    return field(label, input, parent);
  }

  function markSelected() {
    for (const item of tree.querySelectorAll('button[data-tensor-path]')) {
      const active = item.dataset.tensorPath === selectedKey;
      item.classList.toggle('selected', active);
      item.setAttribute('aria-pressed', String(active));
    }
  }

  function tensorButton(node, fullName = false) {
    const row = rowsByPath.get(pathKey(node.path)) || node;
    const item = button('', () => selectTensor(row), 'tensor-node-button');
    item.dataset.tensorPath = pathKey(node.path);
    item.setAttribute('aria-pressed', String(item.dataset.tensorPath === selectedKey));
    item.classList.toggle('selected', item.dataset.tensorPath === selectedKey);
    item.title = row.name;
    item.append(element('span', fullName ? row.name : node.name, 'tensor-node-name'));
    item.append(element('span', shapeLabel(row.shape) + ' · ' + row.dtype, 'tensor-node-meta'));
    return item;
  }

  function appendNodes(container, nodes, depth) {
    let shown = 0;
    const more = button('显示更多结构', nextPage, 'tensor-more');
    function nextPage() {
      more.remove();
      const end = Math.min(shown + pageSize, nodes.length);
      for (; shown < end; shown++) container.append(renderNode(nodes[shown], depth));
      if (shown < nodes.length) container.append(more);
    }
    nextPage();
  }

  function renderNode(node, depth = 0) {
    if (node.kind === 'tensor') return tensorButton(node);
    if (Array.isArray(node.children)) {
      const group = element('details', undefined, 'tensor-group');
      const heading = element('summary');
      heading.append(element('span', node.name, 'tensor-node-name'), element('span', node.kind, 'tensor-node-kind'));
      const children = element('div', undefined, 'tensor-children');
      group.append(heading, children);
      let filled = false;
      function fill() {
        if (filled || !group.open) return;
        filled = true;
        if (node.children.length) appendNodes(children, node.children, depth + 1);
        else if (!node.truncated) children.append(element('p', '空容器', 'tensor-tree-empty'));
        if (node.truncated) children.append(element('p', node.reason || '结构已截断，未继续展开。', 'tensor-tree-empty'));
      }
      group.ontoggle = fill;
      if (depth === 0) { group.open = true; fill(); }
      return group;
    }
    const leaf = element('div', undefined, 'tensor-leaf');
    leaf.append(element('span', node.name, 'tensor-node-name'));
    const value = node.kind === 'scalar' ? (node.value === null ? 'null' : displayValue(node.value))
      : node.reason || (node.kind === 'reference' ? '循环或共享引用' : '无法展开此对象');
    leaf.append(element('span', value, 'tensor-scalar'));
    return leaf;
  }

  function renderTree() {
    if (!data || !alive()) return;
    const query = search.value.trim().toLocaleLowerCase();
    tree.replaceChildren();
    if (query) {
      const matches = data.rows.filter(row => row.name.toLocaleLowerCase().includes(query));
      count.textContent = '匹配 ' + matches.length + ' / ' + data.rows.length + ' 个张量';
      let shown = 0;
      const more = button('显示更多张量', nextPage, 'tensor-more');
      function nextPage() {
        more.remove();
        const end = Math.min(shown + pageSize, matches.length);
        for (; shown < end; shown++) tree.append(tensorButton(matches[shown], true));
        if (shown < matches.length) tree.append(more);
      }
      nextPage();
      if (!matches.length) tree.append(element('p', '没有匹配的张量。', 'tensor-tree-empty'));
    } else {
      count.textContent = data.rows.length + ' 个张量 · 展开容器查看字段';
      tree.append(renderNode(data.tree));
    }
  }
  search.oninput = renderTree;

  function clearSelection() {
    selected = null;
    selectedKey = undefined;
    cancelSlice();
    name.textContent = '选择一个张量';
    metadata.textContent = '';
    form.hidden = true;
    message.textContent = '从左侧结构树选择张量，查看形状和类型；点击“读取切片”后加载数值。';
  }

  function invalidateSlice() {
    cancelSlice();
    message.textContent = '切片设置已更改，点击“读取切片”查看当前窗口。';
  }

  function buildFixedFields() {
    fixedFields.replaceChildren();
    indexControls = [];
    selected.shape.forEach((size, index) => {
      if (axes.includes(index)) return;
      const input = numberField('维度 ' + index + ' 索引', fixedIndices[index], Math.max(0, size - 1), fixedFields, size === 0);
      input.dataset.dimension = String(index);
      indexControls.push({index, input});
    });
    fixedFields.hidden = !indexControls.length;
  }

  function resetWindow() {
    const rowSize = axes[0] === null ? 1 : selected.shape[axes[0]];
    const colSize = axes[1] === null ? 1 : selected.shape[axes[1]];
    rowStart.value = colStart.value = '0';
    rowStart.max = String(Math.max(0, rowSize - 1));
    colStart.max = String(Math.max(0, colSize - 1));
    rowStart.disabled = axes[0] === null || rowSize === 0;
    colStart.disabled = axes[1] === null || colSize === 0;
    rowCount.value = String(Math.max(1, Math.min(64, rowSize)));
    colCount.value = String(Math.max(1, Math.min(64, colSize)));
    rowCount.disabled = axes[0] === null;
    colCount.disabled = axes[1] === null;
  }

  function selectTensor(row) {
    if (!alive()) return;
    selected = row;
    selectedKey = pathKey(row.path);
    cancelSlice();
    markSelected();
    name.textContent = row.name;
    metadata.textContent = '形状 ' + shapeLabel(row.shape) + ' · ' + row.dtype + ' · ' + countLabel(row.elements) + ' 个元素';
    form.hidden = !row.previewable;
    if (!row.previewable) {
      message.textContent = row.reason || '此张量支持查看元信息，暂不支持数值切片。';
      return;
    }
    const rank = row.shape.length;
    axes = rank >= 2 ? [rank - 2, rank - 1] : rank === 1 ? [null, 0] : [null, null];
    fixedIndices = Array(rank).fill(0);
    axisControls = [];
    axesFields.replaceChildren();
    axesFields.hidden = rank === 0;
    for (let position = 0; position < 2; position++) {
      const select = element('select');
      if (rank < 2) {
        const option = element('option', '无（长度 1）');
        option.value = '';
        select.append(option);
      }
      row.shape.forEach((size, index) => {
        const option = element('option', '维度 ' + index + ' · ' + size);
        option.value = String(index);
        select.append(option);
      });
      select.value = axes[position] === null ? '' : String(axes[position]);
      select.onchange = () => {
        for (const {index, input} of indexControls) {
          if (input.validity.valid && input.value !== '') fixedIndices[index] = Number(input.value);
        }
        const old = axes[position];
        const next = select.value === '' ? null : Number(select.value);
        const other = 1 - position;
        axes[position] = next;
        if (next === axes[other]) axes[other] = old;
        axisControls[other].value = axes[other] === null ? '' : String(axes[other]);
        buildFixedFields();
        resetWindow();
        invalidateSlice();
      };
      axisControls.push(field(position === 0 ? '行轴' : '列轴', select, axesFields));
    }
    buildFixedFields();
    windowFields.replaceChildren();
    rowStart = numberField('起始行', 0, 0, windowFields);
    colStart = numberField('起始列', 0, 0, windowFields);
    rowCount = numberField('行数', 64, data.limits?.dimension || 128, windowFields);
    colCount = numberField('列数', 64, data.limits?.dimension || 128, windowFields);
    rowCount.min = colCount.min = '1';
    resetWindow();
    message.textContent = rank ? '选择显示轴和索引，点击“读取切片”加载当前窗口。' : '这是一个标量，点击“读取切片”查看它的值。';
  }

  form.oninput = event => {
    if (event.target.tagName === 'INPUT') invalidateSlice();
  };
  form.onsubmit = event => {
    event.preventDefault();
    void loadSlice();
  };

  function readSelection() {
    if (!form.reportValidity()) return null;
    const inputs = [rowStart, colStart, rowCount, colCount, ...indexControls.map(item => item.input)];
    if (inputs.some(input => input.value === '' || !Number.isSafeInteger(Number(input.value)))) {
      message.textContent = '索引和窗口大小必须是有效整数。';
      return null;
    }
    const rows = Number(rowCount.value), cols = Number(colCount.value);
    if (rows * cols > (data.limits?.values || 4096)) {
      message.textContent = '每个窗口最多 4,096 个值，请减小行数或列数。';
      return null;
    }
    for (const {index, input} of indexControls) fixedIndices[index] = Number(input.value);
    return {path:selected.path, revision:data.revision, axes:[...axes], indices:[...fixedIndices],
      rowStart:Number(rowStart.value), colStart:Number(colStart.value), rows, cols};
  }

  async function loadSlice() {
    if (!selected?.previewable || !alive()) return;
    const selection = readSelection();
    if (!selection) return;
    cancelSlice();
    const epoch = sliceEpoch;
    sliceRequest = new AbortController();
    read.disabled = true;
    detail.setAttribute('aria-busy', 'true');
    message.textContent = '正在读取张量切片…';
    try {
      const response = await fetch('/api/checkpoint/slice?' + new URLSearchParams({path:file.path, selection:JSON.stringify(selection)}), {signal:sliceRequest.signal});
      const value = await response.json();
      if (!alive() || epoch !== sliceEpoch) return;
      if (!response.ok) {
        let text = value.error || '无法读取切片（HTTP ' + response.status + '）。';
        if (response.status === 409) text += ' 请点击“重新读取文件”后再试。';
        throw Error(text);
      }
      if (!Array.isArray(value.values)) throw Error('服务器返回的切片数据无效。');
      sliceData = value;
      message.textContent = '';
      renderResult();
    } catch (error) {
      if (alive() && epoch === sliceEpoch) message.textContent = '切片预览失败：' + error.message;
    } finally {
      if (alive() && epoch === sliceEpoch) {
        read.disabled = false;
        detail.removeAttribute('aria-busy');
        sliceRequest = null;
      }
    }
  }

  function changeView(next) {
    view = next;
    renderResult();
  }

  function renderResult() {
    if (!sliceData || !alive()) return;
    result.hidden = false;
    const info = sliceData.stats || {};
    const count = info.count ?? sliceData.rows * sliceData.cols;
    stats.textContent = '当前窗口 ' + sliceData.rows + ' × ' + sliceData.cols + ' · ' + count + ' 个值'
      + ' · 有限值 ' + (info.finite ?? '—')
      + ' · 最小 ' + displayValue(info.min) + ' · 最大 ' + displayValue(info.max) + ' · 均值 ' + displayValue(info.mean)
      + ((info.nan || info.positiveInfinity || info.negativeInfinity) ? ' · NaN ' + (info.nan || 0)
        + ' · +∞ ' + (info.positiveInfinity || 0) + ' · −∞ ' + (info.negativeInfinity || 0) : '')
      + '（仅统计当前窗口）';
    heatmapButton.disabled = sliceData.heatmap === false;
    if (heatmapButton.disabled && view === 'heatmap') view = 'table';
    tableButton.setAttribute('aria-pressed', String(view === 'table'));
    heatmapButton.setAttribute('aria-pressed', String(view === 'heatmap'));
    content.replaceChildren();
    if (!sliceData.rows || !sliceData.cols || !sliceData.values.length) {
      content.append(element('p', '此张量或当前切片为空，没有可显示的数值。', 'tensor-message'));
      return;
    }
    if (view === 'heatmap') renderHeatmap();
    else renderTable();
  }

  function renderTable() {
    const table = element('table', undefined, 'tensor-value-table');
    table.setAttribute('aria-label', '张量切片数值');
    const header = table.createTHead().insertRow();
    const labels = sliceData.axes || axes;
    const corner = element('th', (labels[0] === null ? '行' : '维度 ' + labels[0]) + ' / '
      + (labels[1] === null ? '列' : '维度 ' + labels[1]));
    corner.scope = 'col';
    header.append(corner);
    for (let column = 0; column < sliceData.cols; column++) {
      const cell = element('th', String(sliceData.colStart + column));
      cell.scope = 'col';
      header.append(cell);
    }
    const body = table.createTBody();
    for (let row = 0; row < sliceData.rows; row++) {
      const line = body.insertRow();
      const heading = element('th', String(sliceData.rowStart + row));
      heading.scope = 'row';
      line.append(heading);
      for (let column = 0; column < sliceData.cols; column++) {
        line.insertCell().textContent = displayValue(sliceData.values[row]?.[column]);
      }
    }
    content.append(table);
  }

  function renderHeatmap() {
    const grid = sliceData;
    const holder = element('div', undefined, 'tensor-heatmap');
    const canvas = element('canvas');
    canvas.width = grid.cols;
    canvas.height = grid.rows;
    canvas.style.width = Math.max(96, Math.min(640, grid.cols * 12)) + 'px';
    canvas.style.height = Math.max(48, Math.min(480, grid.rows * 12)) + 'px';
    canvas.tabIndex = 0;
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', '张量切片热力图。可用方向键查看单元格，灰色表示非有限数值。');
    const context = canvas.getContext('2d');
    if (!context) {
      content.append(element('p', '此浏览器无法绘制热力图，请使用数值表格。', 'tensor-message'));
      return;
    }
    const min = numericValue(grid.stats?.min), max = numericValue(grid.stats?.max);
    const scale = Math.max(Math.abs(min), Math.abs(max), 1);
    const spread = max / scale - min / scale;
    const bitmap = context.createImageData(canvas.width, canvas.height);
    for (let row = 0; row < grid.rows; row++) {
      for (let column = 0; column < grid.cols; column++) {
        const value = numericValue(grid.values[row]?.[column]);
        const position = spread ? (value / scale - min / scale) / spread : .5;
        const rgb = Number.isFinite(value) ? colour(Number.isFinite(position) ? position : .5) : [145,145,145];
        const offset = (row * grid.cols + column) * 4;
        bitmap.data.set([...rgb, 255], offset);
      }
    }
    context.putImageData(bitmap, 0, 0);
    const stage = element('div', undefined, 'tensor-heatmap-stage');
    stage.append(canvas);
    const legend = element('div', undefined, 'tensor-heatmap-legend');
    const bar = element('span', undefined, 'tensor-heatmap-gradient');
    bar.setAttribute('aria-hidden', 'true');
    if (min === max) bar.style.background = 'rgb(' + colour(.5).join(',') + ')';
    legend.append(element('span', displayValue(grid.stats?.min)), bar, element('span', displayValue(grid.stats?.max)));
    const cellInfo = element('p', '', 'tensor-cell-value');
    cellInfo.setAttribute('role', 'status');
    const approximate = grid.values.some(row => row.some(value => typeof value === 'string' && /^-?\d+$/.test(value) && !Number.isSafeInteger(Number(value))));
    const hint = element('p', '颜色按当前窗口的有限值范围归一化；灰色表示 NaN 或无穷值。悬停、点击或使用方向键查看数值。'
      + (approximate ? ' 大整数的颜色使用近似值，数值表格保留原始整数。' : ''), 'tensor-hint');
    let selectedRow = 0, selectedColumn = 0;
    function describe(row, column) {
      selectedRow = Math.max(0, Math.min(grid.rows - 1, row));
      selectedColumn = Math.max(0, Math.min(grid.cols - 1, column));
      const indices = [...(grid.indices || fixedIndices)];
      const displayAxes = grid.axes || axes;
      if (displayAxes[0] !== null) indices[displayAxes[0]] = grid.rowStart + selectedRow;
      if (displayAxes[1] !== null) indices[displayAxes[1]] = grid.colStart + selectedColumn;
      cellInfo.textContent = '索引 ' + shapeLabel(indices) + ' = ' + displayValue(grid.values[selectedRow]?.[selectedColumn]);
    }
    function point(event) {
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      describe(Math.floor((event.clientY - rect.top) / rect.height * grid.rows),
        Math.floor((event.clientX - rect.left) / rect.width * grid.cols));
    }
    canvas.onpointermove = point;
    canvas.onclick = point;
    canvas.onfocus = () => describe(selectedRow, selectedColumn);
    canvas.onkeydown = event => {
      const delta = {ArrowUp:[-1,0], ArrowDown:[1,0], ArrowLeft:[0,-1], ArrowRight:[0,1]}[event.key];
      if (!delta) return;
      event.preventDefault();
      describe(selectedRow + delta[0], selectedColumn + delta[1]);
    };
    describe(0, 0);
    holder.append(stage, legend, cellInfo, hint);
    content.append(holder);
  }

  async function load() {
    if (!alive()) return;
    const epoch = ++listingEpoch;
    listingRequest?.abort();
    listingRequest = new AbortController();
    clearSelection();
    data = null;
    tree.replaceChildren();
    search.value = '';
    refresh.disabled = true;
    layout.hidden = true;
    summary.textContent = '正在读取文件结构和张量元信息…';
    try {
      const response = await fetch('/api/checkpoint?' + new URLSearchParams({path:file.path}), {signal:listingRequest.signal});
      const value = await response.json();
      if (!alive() || epoch !== listingEpoch) return;
      if (!response.ok) throw Error(value.error || '无法读取文件（HTTP ' + response.status + '）。');
      if (!Array.isArray(value.rows) || !value.tree) throw Error('服务器返回的文件结构无效。');
      data = value;
      rowsByPath = new Map(data.rows.map(row => [pathKey(row.path), row]));
      summary.textContent = data.rows.length + ' 个张量 · 已读取结构，数值按需加载'
        + (data.truncated ? ' · 部分结构未展示（最多 ' + (data.limits?.nodes || 10000).toLocaleString() + ' 个节点、32 层）。' : '');
      if (!data.rows.length) message.textContent = '文件中没有可预览的张量，可在结构树中查看普通字段。';
      renderTree();
      layout.hidden = false;
    } catch (error) {
      if (alive() && epoch === listingEpoch) summary.textContent = '张量预览失败：' + error.message;
    } finally {
      if (alive() && epoch === listingEpoch) {
        refresh.disabled = false;
        listingRequest = null;
      }
    }
  }

  await load();
}
