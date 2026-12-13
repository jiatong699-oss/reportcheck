"""Checks of the experiment's own parts: python -m unittest test_rag (in experiments/rag, with its packages installed)."""

import unittest

from langchain_core.documents import Document

from corpus import questions, tables
from evaluate import shipments, sums
from resolve import Condition, Pick, Row, correct, cost
from retrieval import fuse, tokens


class CorpusTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tables = tables()
        cls.by_id = {t.id: t for t in cls.tables}
        cls.questions = questions(cls.tables)

    def test_sizes(self):
        self.assertEqual(len(self.tables), 20)
        self.assertEqual(len(self.questions), 106)
        self.assertEqual(sum(q.language != 'en' for q in self.questions), 28)

    def test_every_number_sits_in_its_sentence_and_needs_rows_that_exist(self):
        for q in self.questions:
            self.assertIn(q.number, q.sentence, q.id)
            self.assertTrue(q.rows, q.id)
            self.assertLessEqual(max(q.rows), len(self.by_id[q.table].rows) - 1, q.id)

    def test_a_pick_made_from_the_label_is_right_and_a_wrong_table_is_not(self):
        for q in self.questions:
            t = self.by_id[q.table]
            labels = [i for i, h in enumerate(t.headers) if 'metric' not in t.columns.get(h, '')]
            rows = [Row(conditions=[Condition(column=t.headers[i], value=t.rows[k][i]) for i in labels]) for k in q.rows]
            metric = q.resolution['metric'].split(':', 1)[-1]
            self.assertEqual(
                correct(Pick(table=q.table, column=metric, rows=rows), q, self.by_id), {'table': True, 'column': True, 'rows': True}, q.id
            )
            self.assertFalse(correct(Pick(table='none', column=metric, rows=rows), q, self.by_id)['rows'])
            if len(rows) > 1:
                self.assertFalse(correct(Pick(table=q.table, column=metric, rows=rows[:-1]), q, self.by_id)['rows'], q.id)

    def test_a_condition_that_picks_several_rows_is_wrong(self):
        q = next(q for q in self.questions if q.id == 'sales-1/sales-01')
        loose = Pick(table=q.table, column='revenue', rows=[Row(conditions=[Condition(column='region', value='North')])])
        self.assertFalse(correct(loose, q, self.by_id)['rows'])


class PartsTests(unittest.TestCase):
    def test_chinese_is_split_into_characters_and_pairs(self):
        self.assertEqual(tokens('失業率 4.7% CPI'), ['失', '業', '率', '失業', '業率', '4.7', 'cpi'])

    def test_fusion_rewards_documents_both_searches_rank_high(self):
        a, b, c = (Document(x, id=x) for x in 'abc')
        self.assertEqual([d.id for d in fuse({'one': [a, b, c], 'two': [b, c, a]})], ['b', 'a', 'c'])

    def test_cost_counts_cache_reads_and_writes_at_their_prices(self):
        usage = {'input_tokens': 1000, 'output_tokens': 100, 'input_token_details': {'cache_read': 600, 'cache_creation': 300}}
        self.assertAlmostEqual(cost(usage), 100 * 4e-6 + 600 * 0.2e-6 + 300 * 5e-6 + 100 * 20e-6)

    def test_the_sums_need_the_rows_they_add_up(self):
        self.assertEqual([len(rows) for _, rows in sums(shipments())], [24, 3, 36])


if __name__ == '__main__':
    unittest.main()
