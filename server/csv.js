export class CsvError extends Error {}

// CSVを行と列に分ける。"" で囲まれた値の中のカンマ、改行、引用符にも対応する
function parseRows(text) {
  const rows = [];
  let row = [];
  let value = '';
  let state = 'start'; // start: 値の先頭, plain: 通常の値, quoted: 引用符の中, closed: 引用符の後
  let line = 1;
  let rowLine = 1;

  const endValue = () => {
    row.push(value);
    value = '';
    state = 'start';
  };
  const endRow = () => {
    endValue();
    if (row.length > 1 || row[0] !== '') rows.push({ line: rowLine, values: row });
    row = [];
  };

  for (let i = 0; i < text.length; i += 1) {
    let char = text[i];
    if (char === '\r' && state !== 'quoted') {
      if (text[i + 1] === '\n') i += 1;
      char = '\n';
    }
    if (state === 'quoted') {
      if (char === '"' && text[i + 1] === '"') {
        value += '"';
        i += 1;
      } else if (char === '"') {
        state = 'closed';
      } else {
        if (char === '\n') line += 1;
        value += char;
      }
    } else if (char === ',') {
      endValue();
    } else if (char === '\n') {
      endRow();
      line += 1;
      rowLine = line;
    } else if (char === '"' && state === 'start') {
      state = 'quoted';
    } else if (char === '"' || state === 'closed') {
      throw new CsvError(`${line}行目: 引用符(")の使い方が正しくありません。`);
    } else {
      value += char;
      state = 'plain';
    }
  }
  if (state === 'quoted') throw new CsvError(`${rowLine}行目: 引用符(")が閉じられていません。`);
  endRow();
  return rows;
}

// UTF-8(BOMあり・なし)のCSVを読み、{ line, record } の配列にして返す
export function parseCsv(buffer, requiredHeaders) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw new CsvError('文字コードがUTF-8ではありません。UTF-8で保存し直してください。');
  }
  const [header, ...rows] = parseRows(text);
  if (!header) throw new CsvError('CSVが空です。');

  const names = header.values;
  const missing = requiredHeaders.filter((name) => !names.includes(name));
  if (missing.length > 0) throw new CsvError(`必要な列がありません: ${missing.join('、')}`);
  if (new Set(names).size !== names.length) throw new CsvError('同じ名前の列が複数あります。');

  return rows.map(({ line, values }) => {
    if (values.length !== names.length) {
      throw new CsvError(`${line}行目: 列の数が見出しと違います。`);
    }
    return { line, record: Object.fromEntries(names.map((name, i) => [name, values[i].trim()])) };
  });
}
