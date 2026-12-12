import { useT } from '../i18n';

export function PlanView() {
  const t = useT();
  return (
    <section id="plan" className="view">
      <div className="title-row">
        <div>
          <h1>{t('User guide', '使用说明')}</h1>
        </div>
      </div>
      <div className="plan-grid">
        <section className="panel start-panel">
          <h2>{t('What files do I need?', '准备什么文件？')}</h2>
          <p>
            {t(
              'A report as a Word document (.docx, .doc, .wps), PDF, RTF, OpenDocument text, PowerPoint (.pptx), web page or plain text, and the data it cites as an Excel workbook (.xlsx, .xls, .et), OpenDocument spreadsheet, or CSV and other delimited text, up to 5,000 rows. Text in UTF-8, GBK or Big5 is recognised automatically.',
              '一份报告（Word .docx/.doc/.wps、PDF、RTF、OpenDocument 文档、PowerPoint .pptx、网页或纯文本），以及它引用的数据（Excel .xlsx/.xls/.et、OpenDocument 表格，或 CSV 等分隔文本，最多 5000 行）。UTF-8、GBK、Big5 编码会自动识别。',
            )}
          </p>
          <h2>{t('What is checked?', '核验哪些内容？')}</h2>
          <p>
            {t(
              'Values, differences and percentage changes in the report, against the CSV.',
              '报告中的数值、差值和百分比变化，与 CSV 数据逐一核对。',
            )}
          </p>
          <p>
            {t(
              'A workbook with several sheets can be used whole: an overview sheet is read as the report, and its key numbers are checked against the tables on the other sheets, added up where needed.',
              '含多张工作表的 Excel 可以整本使用：总览那张表当报告，其中的重点数字会和其他工作表里的数据核对，需要时自动加总。',
            )}
          </p>
          <p>
            {t(
              'A table made from raw data, such as a monthly summary, can be checked against that data: choose the table as the report and the raw data as the data. The summary explains what each column means, and you can ask what any number is made of.',
              '用原始数据做出来的表，比如每月汇总，可以和原始数据核对：表格放在报告一栏，原始数据放在数据一栏。摘要会解释每一列的意思，还可以问任意一个数字由哪几部分组成。',
            )}
          </p>
          <p>
            {t(
              'The results, the data tables and the evaluation tables can be exported as Excel, Word or PDF with the Export button.',
              '核验结果、数据表和评测表格都可以用「导出」按钮存成 Excel、Word 或 PDF。',
            )}
          </p>
          <h2>{t('How do I see the source?', '怎样查看来源？')}</h2>
          <p>
            {t(
              'Select a number in the report to see the calculation and source rows. Select a source cell to see every check that uses it.',
              '选择报告中的数字，查看计算和源数据。点击源单元格，可查看所有使用它的核验项。',
            )}
          </p>
        </section>
        <section className="panel start-panel">
          <h2>{t('What do the results mean?', '结果是什么意思？')}</h2>
          <p>{t('Match: agrees with the data at the precision the report uses.', '一致：按报告写出的精度，与数据算出的值相同。')}</p>
          <p>{t('Mismatch: differs from the data at that precision.', '不一致：按报告写出的精度，与数据算出的值不同。')}</p>
          <p>
            {t(
              'Needs review: the sentence leaves something open, such as which group or which periods. You can re-check it or decide yourself.',
              '待确认：句子里有没写清楚的地方，比如指哪个分组、哪两个时期。可以重新核验，也可以自己判断。',
            )}
          </p>
          <h2>{t('Asking questions', '提问')}</h2>
          <p>
            {t(
              'Ask about any number from the box on the report page. To ask anything, add an Anthropic API key in Settings.',
              '在报告页的输入框里提问。要问任意问题，可以在“设置”里填入 Anthropic API 密钥。',
            )}
          </p>
          <h2>{t('Where are my checks kept?', '核验记录保存在哪里？')}</h2>
          <p>{t('In this browser.', '保存在当前浏览器里。')}</p>
        </section>
      </div>
    </section>
  );
}
