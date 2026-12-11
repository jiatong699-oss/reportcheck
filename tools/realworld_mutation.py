"""Offline mutation audit. No model calls or natural test access."""

import argparse, json, sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from reportcheck.realworld import regression, mutation_run


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--root', type=Path, default=Path(__file__).resolve().parents[1] / 'bench/realworld')
    p.add_argument('--output', type=Path)
    a = p.parse_args()
    result = {'regression': regression(a.root), 'mutations': mutation_run(a.root)}
    text = json.dumps(result, ensure_ascii=False, indent=2) + '\n'
    if a.output:
        a.output.write_text(text, encoding='utf-8')
    print(
        json.dumps(
            {
                'reports': len(result['regression']['reports']),
                'flagged_mismatches': result['regression']['flagged_mismatches'],
                'anchor_failures': result['regression']['anchor_failures'],
                'mutations': result['mutations'],
            }
        )
    )
    return int(
        bool(
            result['regression']['flagged_mismatches']
            or result['regression']['anchor_failures']
            or result['mutations']['verbatim_numeric']['missed']
            or any(not c['clean_all_match'] or not c['caught'] for c in result['mutations']['controlled_templates_on_real_data'].values())
        )
    )


if __name__ == '__main__':
    raise SystemExit(main())
