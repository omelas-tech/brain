"""Cron jobs and subagents never trigger automatic writes; explicit tools still work."""

from __future__ import annotations

import json
import unittest

from testutil import BrainTestCase

NOTE = "User is training for the October marathon; long runs happen on Sundays."


class TestAgentContext(BrainTestCase):
    def setUp(self):
        super().setUp()
        self.fake_run.responses["memorize"] = json.dumps({"stored": [{"id": "mem_1"}]})
        self.fake_run.responses["recall"] = json.dumps(
            [{"id": "mem_a", "title": "Plan", "path": "personal/plan.md", "type": "goal", "score": 0.8}]
        )
        self.fake_run.responses["reinforce"] = "{}"

    def _provider(self, context):
        provider = self.mod.BrainMemoryProvider()
        provider.initialize("s1", hermes_home=str(self.hermes_home), agent_context=context)
        return provider

    def _run_automatic(self, provider):
        provider.on_memory_write("add", "memory", NOTE)
        if provider._mirror_thread is not None:
            provider._mirror_thread.join(timeout=5)
        provider.handle_tool_call("brain_recall", {"query": "plan"})
        provider.on_session_end([])

    def test_non_primary_contexts_write_nothing_automatically(self):
        for context in ("cron", "subagent"):
            with self.subTest(context=context):
                self._run_automatic(self._provider(context))
                self.assertEqual(self.fake_run.calls_for("memorize"), [])
                self.assertEqual(self.fake_run.calls_for("reinforce"), [])
                self.assertFalse((self.brain_home / "contexts.json").exists())

    def test_primary_context_writes(self):
        self._run_automatic(self._provider("primary"))
        self.assertEqual(len(self.fake_run.calls_for("memorize")), 1)
        self.assertEqual(len(self.fake_run.calls_for("reinforce")), 1)
        self.assertTrue((self.brain_home / "contexts.json").exists())

    def test_explicit_memorize_works_in_cron(self):
        out = self._provider("cron").handle_tool_call(
            "brain_memorize",
            {"memories": [{"title": "T", "type": "learning", "path": "personal/t.md", "content": NOTE}]},
        )
        self.assertIn("Stored 1 memory", out)

    def test_query_starting_with_dashes_is_not_a_flag(self):
        self._provider("primary").handle_tool_call("brain_recall", {"query": "--all plans"})
        argv, _ = self.fake_run.calls_for("recall")[0]
        self.assertFalse(argv[2].startswith("-"))
        self.assertEqual(argv[2].strip(), "--all plans")


if __name__ == "__main__":
    unittest.main()
