import type { Lang } from '../i18n';

const MESSAGES: Record<string, [string, string]> = {
  csv_too_large: ['The data table is larger than 5 MB.', '数据表格超过 5 MB。'],
  report_too_large: ['The report is larger than 2 MB.', '报告超过 2 MB。'],
  invalid_utf8: ['The file is not valid UTF-8 text. Save it as UTF-8 and try again.', '文件不是有效的 UTF-8 文本，请另存为 UTF-8 后重试。'],
  invalid_csv_character: ['The data table contains a NUL character.', '数据表格中含有 NUL 字符。'],
  empty_column_name: ['A column in the data table has no name in its header row.', '数据表格有一列在表头行没有列名。'],
  duplicate_column_name: ['Two columns in the data table share the same name.', '数据表格里有两列同名。'],
  too_many_columns: ['The data table has more than 50 columns.', '数据表格超过 50 列。'],
  too_many_rows: ['The data table has more than 5,000 rows.', '数据表格超过 5000 行。'],
  damaged_record: ['A row in the data table has the wrong number of cells.', '数据表格中某一行的格数不对。'],
  empty_csv: ['The data table is empty.', '数据表格是空的。'],
  empty_dataset: ['The data table has a header row but no data rows.', '数据表格只有表头，没有数据行。'],
  report_domain_exceeded: ['The report is too long (over 20,000 words).', '报告太长（超过 20000 词）。'],
  invalid_scale: ['A scale must be a positive number.', '倍数必须是正数。'],
  invalid_unit: ['A unit is too long.', '单位太长。'],
  docx_unreadable: [
    'This Word file could not be read. Try saving it as .docx again, or paste the text.',
    '无法读取这个 Word 文件。请重新另存为 .docx，或直接粘贴文本。',
  ],
  engine_failed: [
    'The verification engine could not start in this browser. Please try a recent Chrome, Edge, Firefox or Safari.',
    '核验引擎无法在这个浏览器中启动。请使用较新的 Chrome、Edge、Firefox 或 Safari。',
  ],
  engine_error: [
    'The program failed on this step, so it was not completed. Reloading the page tries it again.',
    '程序处理这一步时出错，这一步没有完成。刷新页面会再试一次。',
  ],
  engine_integrity_failed: [
    'The engine files did not match their checksums, so nothing was run. Reload the page.',
    '引擎文件校验不通过，没有执行核验。请刷新页面。',
  ],
  unsupported_file: [
    'This file could not be read. Reports: Word, PDF, PowerPoint, RTF, web page or text. Data: Excel, OpenDocument or CSV.',
    '无法读取这个文件。报告可用 Word、PDF、PPT、RTF、网页或文本；数据可用 Excel、OpenDocument 表格或 CSV。',
  ],
  unreadable_text: [
    'The text encoding of this file could not be recognised. Save it as UTF-8 and try again.',
    '无法识别这个文件的文字编码，请另存为 UTF-8 后重试。',
  ],
  wrong_encoding: ['The file cannot be read in that encoding.', '无法按这个编码读取该文件。'],
  data_file_as_report: ['This is a data file. Choose it as the data, next to the report.', '这是数据文件，请在数据一栏选择。'],
  xls_unsupported: [
    'Older Excel files (.xls) cannot be read. In Excel, save it as .xlsx or CSV.',
    '无法读取旧版 Excel 文件（.xls）。请在 Excel 里另存为 .xlsx 或 CSV。',
  ],
  xlsx_unreadable: [
    'This Excel file could not be read. Save it again as .xlsx, or export it as CSV.',
    '无法读取这个 Excel 文件。请重新另存为 .xlsx，或导出为 CSV。',
  ],
  xlsx_too_large: ['The workbook is too large (over 300,000 cells).', '工作簿太大（超过 30 万个单元格）。'],
  xlsx_empty: ['No worksheet in this file has a header row and data.', '这个文件里没有含表头和数据的工作表。'],
  report_file_as_data: ['This is a document, not a table. Choose it as the report.', '这是文档，不是表格，请在报告一栏选择。'],
  report_empty: ['No text was found in this file.', '这个文件里没有读到文字。'],
  doc_unreadable: [
    'This Word file could not be read. Save it again as .docx or PDF.',
    '无法读取这个 Word 文件。请重新另存为 .docx 或 PDF。',
  ],
  doc_protected: ['This Word file is password-protected.', '这个 Word 文件设有密码，无法读取。'],
  rtf_unreadable: ['This RTF file could not be read.', '无法读取这个 RTF 文件。'],
  odt_unreadable: ['This OpenDocument file could not be read.', '无法读取这个 OpenDocument 文件。'],
  pptx_unreadable: ['This PowerPoint file has no readable text.', '无法读取这个 PowerPoint 文件里的文字。'],
  ppt_unsupported: [
    'Older PowerPoint files (.ppt) cannot be read. Save it as .pptx or PDF.',
    '无法读取旧版 PowerPoint 文件（.ppt）。请另存为 .pptx 或 PDF。',
  ],
  xls_old: [
    'This Excel file is from Excel 95 or earlier. Save it as .xlsx or CSV.',
    '这是 Excel 95 或更早版本的文件。请另存为 .xlsx 或 CSV。',
  ],
  xls_protected: ['This Excel file is password-protected.', '这个 Excel 文件设有密码，无法读取。'],
  image_unsupported: [
    'Pictures cannot be read yet. Use the original document, or a PDF exported from it.',
    '暂时无法读取图片。请使用原始文档，或由它导出的 PDF。',
  ],
  apple_unsupported: [
    'Pages, Numbers and Keynote files cannot be read. Export as Word, Excel, PDF or CSV.',
    '无法读取 Pages、Numbers、Keynote 文件。请导出为 Word、Excel、PDF 或 CSV。',
  ],
  pdf_unreadable: ['This PDF could not be read.', '无法读取这个 PDF。'],
  pdf_protected: ['This PDF is password-protected.', '这个 PDF 设有密码，无法读取。'],
  pdf_no_text: [
    'This PDF has no text to read; it may be a scan. Use a PDF exported from the original document.',
    '这个 PDF 里没有可读取的文字，可能是扫描件。请使用从原文档导出的 PDF。',
  ],
  pdf_too_long: ['The PDF has more than 200 pages.', 'PDF 超过 200 页。'],
  page_address: [
    'That is not the address of a public web page. Enter one starting with http:// or https://.',
    '这不是公开网页的网址。请输入以 http:// 或 https:// 开头的网址。',
  ],
  page_unreachable: [
    'The web page could not be opened. Check the address, or save the page and add the file.',
    '网页打不开。请检查网址，或把网页另存后放入文件。',
  ],
  page_not_html: ['That address is not a web page (HTML or text). Download the file and add it.', '这个网址不是网页（HTML 或文本）。请下载文件后放入。'],
  page_too_large: ['The web page is larger than 2 MB.', '网页超过 2 MB。'],
  page_limit: [
    'Web pages can no longer be read today. Save the page and add the file.',
    '今天读取网页的次数已用完。请把网页另存后放入文件。',
  ],
};

/** The message for an error code. A code without one is logged, not shown: the visitor gets a plain sentence. */
export function errorText(code: string, lang: Lang): string {
  const m = MESSAGES[code];
  if (m) return lang === 'zh' ? m[1] : m[0];
  console.warn('ReportCheck error without a message', code);
  return lang === 'zh' ? '这一步没有完成，请稍后再试。' : 'This step could not be completed. Please try again later.';
}
