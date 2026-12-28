// RFC 4180 CSV 编码。记录以 CRLF 分隔，字段含逗号/引号/换行时整体加引号，内部引号双写。

export function csvEscape(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(text)) {
    return '"' + text.replace(/"/g, '""') + '"';
  }
  return text;
}

export function csvLine(cells: unknown[]): string {
  return cells.map(csvEscape).join(',') + '\r\n';
}
