"""New interactions use temporary human packets; no real annotations are opened."""

import io
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from reportcheck.interactive_review import Prompts, selector, build_resolution
from reportcheck.contracts import draft, confirm
from reportcheck.parser import dataset
from test_interactive_review import packet_at, run_dialogue


class ReviewUsabilityTests(TestCase):
    def test_stable_end_number_and_non_numeric_reprints_options(self):
        data = dataset(b'period,amount\nQ1,10\nQ2,20\nQ3,30\n')
        col = {'name': 'period', 'column_id': 'col:period'}
        answers = iter(['Q3', '2', '3'])
        output = io.StringIO()
        result = selector(Prompts(lambda _: next(answers), output), col, data, 'end', exclude='Q2')
        assert result['equals'] == 'val:Q3'
        text = output.getvalue()
        assert text.count('3. Q3') == 3
        assert '2. Q2（已选为 base）' in text
        assert '请输入编号，例如 1' in text

    def test_only_time_column_is_automatic(self):
        data = dataset(b'region,period,amount\nNorth,Q1,10\nNorth,Q2,20\n')
        contract = draft(data)
        contract['columns'][-1].update(unit='USD', input_scale='1')
        contract = confirm(contract, data)
        answers = iter(['2', '1', '1', '1', '2'])
        output = io.StringIO()
        result = build_resolution(Prompts(lambda _: next(answers), output), data, contract)
        assert result['base']['equals'] == 'val:Q1' and result['end']['equals'] == 'val:Q2'
        assert '只有一个选项，自动选择' in output.getvalue()

    def test_short_notes_can_be_confirmed_or_edited_without_changing_saved_rows(self):
        answers = iter(['短理由', 'edit', '独立计算与歧义的详细记录'])
        output = io.StringIO()
        assert Prompts(lambda _: next(answers), output).notes('notes') == '独立计算与歧义的详细记录'
        with TemporaryDirectory() as tmp:
            packet = packet_at(Path(tmp), 1)
            result, shown = run_dialogue(packet, iter(['3', '短理由', '', 'human']))
            assert result['complete'] and '少于 10' in shown
            original = (packet / 'annotation.csv').read_bytes()
            run_dialogue(packet, iter([]))
            assert (packet / 'annotation.csv').read_bytes() == original
