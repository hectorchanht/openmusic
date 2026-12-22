#!/usr/bin/env python3
"""Seam tests for the dawn-gate secret-file name rule.

Both sides matter: a real secret file must fail the gate, and a file with the
word "secretary" must not (a gate that is always red hides a real leak).
Each case runs the real check.py on a temporary tree and reads its exit code.

Same file in every gated repo. Source: agent-board tools/dawn-gate-fleet/.
"""
import os
import subprocess
import sys
import tempfile
import unittest

CHECK = os.path.join(os.path.dirname(os.path.abspath(__file__)), "check.py")

MUST_FAIL = [
    "secret", "secrets.json", "client-secret.json", "client_secret.json",
    "clientSecret.txt", "mysecrets.yml", "secret-ary.json", "credentials.json",
    "secretary-secret.json", "secretarykey.json", "secretariat_client-secret.json",
    ".env", ".env.production", "server.pem", "server.key",
]
MUST_PASS = [
    "un-security-council-recommends-catherine-pollard-caretaker-secretary-general.mp4",
    "secretary.jpg", "Secretary-General.html", "us-undersecretary-visits.jpg",
    "defence-secretaries-meet.mp4", "un-secretariat-budget.vtt",
    "secretarial-pool.html", ".env.example",
]


def gate(name):
    with tempfile.TemporaryDirectory() as root:
        os.makedirs(os.path.join(root, "videos"))
        open(os.path.join(root, "videos", name), "w").close()
        r = subprocess.run([sys.executable, "-B", CHECK, root], capture_output=True, text=True)
        return r.returncode, r.stdout + r.stderr


class SecretNameRule(unittest.TestCase):
    def test_secret_files_fail(self):
        for name in MUST_FAIL:
            with self.subTest(name=name):
                code, out = gate(name)
                self.assertEqual(code, 1, out)
                self.assertIn("secret-pattern file: videos/" + name, out)

    def test_secretary_words_pass(self):
        for name in MUST_PASS:
            with self.subTest(name=name):
                code, out = gate(name)
                self.assertEqual(code, 0, out)


if __name__ == "__main__":
    unittest.main()
