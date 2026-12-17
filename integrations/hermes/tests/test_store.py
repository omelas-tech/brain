"""Which store a Hermes profile uses, and what the brain CLI is given."""

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from testutil import BrainTestCase

OLD_SETUP = {"project": "hermes", "top_recall": 6, "auto_reinforce": True, "brain_bin": "brain"}


class StoreTestCase(BrainTestCase):
    def setUp(self):
        super().setUp()
        os.environ.pop("BRAIN_DIR")
        self.user_home = self.tmp / "user"
        self.shared = self.user_home / ".brain"
        self.shared.mkdir(parents=True)
        (self.shared / "index.json").write_text("{}", encoding="utf-8")
        patcher = mock.patch.object(self.mod.Path, "home", lambda: self.user_home)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.fake_run.responses["init"] = self._init

    @staticmethod
    def _init(argv, kwargs):
        store = Path(kwargs["env"]["BRAIN_DIR"])
        store.mkdir(parents=True, exist_ok=True)
        (store / "index.json").write_text("{}", encoding="utf-8")
        return "Created"

    def store_of(self, **config):
        return self.make_provider(**config)._store_dir()


class TestStoreChoice(StoreTestCase):
    def test_new_profile_gets_its_own_store(self):
        provider = self.make_provider()
        self.assertEqual(provider._store_dir(), self.hermes_home / "brain")
        self.assertEqual(len(self.fake_run.calls_for("init")), 1)
        provider.handle_tool_call("brain_recall", {"query": "x"})
        for _argv, kwargs in self.fake_run.calls:
            self.assertEqual(kwargs["env"]["BRAIN_DIR"], str(self.hermes_home / "brain"))

    def test_two_profiles_do_not_share(self):
        first = self.make_provider()
        other = self.tmp / "other"
        other.mkdir()
        second = self.mod.BrainMemoryProvider()
        second.initialize("s", hermes_home=str(other))
        self.assertNotEqual(first._store_dir(), second._store_dir())

    def test_new_profile_stays_separate_after_mirroring(self):
        self.make_provider()
        (self.hermes_home / "brain-mirror.json").write_text('{"hashes": []}', encoding="utf-8")
        self.assertEqual(self.store_of(), self.hermes_home / "brain")

    def test_sharing_is_a_choice(self):
        self.assertEqual(self.store_of(store="shared"), self.shared)
        self.assertEqual(self.fake_run.calls_for("init"), [])

    def test_a_partial_config_does_not_share(self):
        self.assertEqual(self.store_of(project="life"), self.hermes_home / "brain")

    def test_unknown_value_does_not_share(self):
        self.assertEqual(self.store_of(store="everything"), self.hermes_home / "brain")

    def test_brain_dir_is_used_unless_config_says_otherwise(self):
        os.environ["BRAIN_DIR"] = str(self.brain_home)
        self.assertEqual(self.store_of(), self.brain_home)
        self.assertEqual(self.store_of(store="profile"), self.hermes_home / "brain")

    def test_profiles_from_before_1_2_keep_the_shared_store(self):
        self.assertEqual(self.store_of(**OLD_SETUP), self.shared)
        self.assertEqual(self.store_of(**OLD_SETUP, store="profile"), self.hermes_home / "brain")

    def test_mirrored_profile_from_before_1_2_keeps_the_shared_store(self):
        (self.hermes_home / "brain-mirror.json").write_text('{"hashes": []}', encoding="utf-8")
        self.assertEqual(self.store_of(), self.shared)

    def test_setup_offers_the_store_in_use(self):
        field = self.make_provider().get_config_schema()[0]
        self.assertEqual((field["key"], field["default"]), ("store", "profile"))
        self.assertEqual(field["choices"], ["profile", "shared"])
        self.assertEqual(self.make_provider(**OLD_SETUP, store="shared").get_config_schema()[0]["default"], "shared")

    def test_setup_choice_is_saved(self):
        provider = self.make_provider()
        provider.save_config({"store": "shared"}, str(self.hermes_home))
        self.assertEqual(json.loads((self.hermes_home / "brain.json").read_text()), {"store": "shared"})


class TestStoreUse(StoreTestCase):
    def test_bodies_are_read_from_the_same_store(self):
        provider = self.make_provider()
        (self.shared / "a.md").write_text("shared text", encoding="utf-8")
        self.assertEqual(provider._read_memory_body("a.md"), "")
        (self.hermes_home / "brain" / "a.md").write_text("profile text", encoding="utf-8")
        self.assertEqual(provider._read_memory_body("a.md"), "profile text")

    def test_session_entry_goes_to_the_same_store(self):
        provider = self.make_provider()
        provider.sync_turn("plan the garden", "ok")
        provider.on_session_end([])
        self.assertTrue((self.hermes_home / "brain" / "contexts.json").exists())
        self.assertFalse((self.shared / "contexts.json").exists())

    def test_cron_creates_the_store_only_to_store_a_memory(self):
        provider = self.mod.BrainMemoryProvider()
        provider.initialize("c", hermes_home=str(self.hermes_home), agent_context="cron")
        self.assertEqual(self.fake_run.calls, [])
        provider.handle_tool_call("brain_memorize", {"memories": [{
            "title": "T", "type": "learning", "cognitive_type": "semantic",
            "path": "professional/t.md", "content": "text"}]})
        self.assertEqual([a[1] for a, _ in self.fake_run.calls], ["init", "memorize"])

    def test_old_cli_is_reported(self):
        self.fake_run.responses["init"] = "Unknown command"
        with self.assertLogs(self.mod.logger, "WARNING") as logs:
            self.make_provider()
        self.assertIn("0.13.0", "\n".join(logs.output))

    def test_backup_covers_only_what_hermes_does_not(self):
        self.assertEqual(self.make_provider().backup_paths(), [])
        self.assertEqual(self.make_provider(store="shared").backup_paths(), [str(self.shared)])

    def test_empty_profile_store_mentions_the_shared_one(self):
        provider = self.make_provider()
        hint = self.mod.SHARE_HINT
        self.assertNotIn("memory setup brain", hint)  # that command asks nothing
        self.assertIn(hint, provider._format_session_start({"memory_count": 0}))
        self.assertNotIn(hint, provider._format_session_start({"memory_count": 2}))
        (self.shared / "index.json").unlink()
        self.assertNotIn(hint, provider._format_session_start({"memory_count": 0}))

    def test_paths_shown_to_the_model_hide_the_account_name(self):
        self.assertEqual(self.make_provider(store="shared")._store_label(), "~/.brain")


class TestChildEnvironment(StoreTestCase):
    SECRETS = ("OPENAI_API_KEY", "ANTHROPIC_API_KEY", "TELEGRAM_BOT_TOKEN", "AWS_SECRET_ACCESS_KEY", "NODE_OPTIONS")

    def test_cli_does_not_get_credentials(self):
        with mock.patch.dict(os.environ, {name: "secret" for name in self.SECRETS}):
            self.make_provider().handle_tool_call("brain_recall", {"query": "x"})
        self.assertTrue(self.fake_run.calls)
        for _argv, kwargs in self.fake_run.calls:
            self.assertFalse(set(self.SECRETS) & set(kwargs["env"]))
            self.assertIn("PATH", kwargs["env"])
            self.assertEqual(kwargs["env"]["BRAIN_AGENT"], "hermes")

    def test_hook_uses_the_same_list(self):
        source = (Path(__file__).parents[1] / "agent-hooks" / "_brain_hook.py").read_text(encoding="utf-8")
        provider = Path(self.mod.__file__).read_text(encoding="utf-8")
        start, end = provider.index("_ENV_NAMES = "), provider.index("_ENV_PREFIXES = ")
        self.assertIn(provider[start:end], source)
        self.assertNotIn("dict(os.environ)", source + provider)


if __name__ == "__main__":
    unittest.main()
