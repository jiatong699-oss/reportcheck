"""CI must fail if a test is skipped; optional browser tests are a separate job."""

import pytest


@pytest.fixture(autouse=True)
def offline_model_transport(monkeypatch):
    from reportcheck.model_adapter import ModelAdapter

    monkeypatch.setenv('REPORTCHECK_PROVIDER', 'fake')

    def blocked(*args, **kwargs):
        raise AssertionError('Real model transport is forbidden in tests')

    monkeypatch.setattr(ModelAdapter, '_post', blocked)


def pytest_sessionfinish(session, exitstatus):
    reporter = session.config.pluginmanager.get_plugin('terminalreporter')
    if reporter and reporter.stats.get('skipped'):
        session.exitstatus = 1
