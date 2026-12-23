#!/usr/bin/env python3
import os
import pathlib
import subprocess
import tempfile
import unittest

SCRIPT = pathlib.Path(__file__).with_name("tracker-release-needed.sh")
MOCK = '''#!/usr/bin/env bash
if [[ "$*" == "api repos/nandurpm/portfolio" ]]; then
  [[ "$SCENARIO" != "repo-inaccessible" ]]
  exit
fi
case "$SCENARIO" in
  published) printf 'HTTP/2.0 200 OK\n'; exit 0;;
  absent) printf 'HTTP/2.0 404 Not Found\n'; exit 1;;
  unauthorized) printf 'HTTP/2.0 401 Unauthorized\n'; exit 1;;
  forbidden) printf 'HTTP/2.0 403 Forbidden\n'; exit 1;;
  rate-limit) printf 'HTTP/2.0 429 Too Many Requests\n'; exit 1;;
  server) printf 'HTTP/2.0 500 Internal Server Error\n'; exit 1;;
  timeout) echo "synthetic timeout" >&2; exit 1;;
  ambiguous) printf 'unexpected body\n'; exit 1;;
esac
exit 99
'''

class ReleaseGuardTests(unittest.TestCase):
    def run_case(self, scenario, event="push", ref="branch"):
        with tempfile.TemporaryDirectory() as tmp:
            gh = pathlib.Path(tmp) / "gh"
            gh.write_text(MOCK)
            gh.chmod(0o755)
            output = pathlib.Path(tmp) / "output"
            p = subprocess.run(
                ["bash", str(SCRIPT), "3.1.0"],
                env={**os.environ, "PATH": f"{tmp}:{os.environ['PATH']}",
                     "SCENARIO": scenario, "GITHUB_EVENT_NAME": event,
                     "GITHUB_REF_TYPE": ref, "GITHUB_REPOSITORY": "nandurpm/portfolio",
                     "GITHUB_OUTPUT": str(output)},
                capture_output=True, text=True)
            return p.returncode, output.read_text().strip() if output.exists() else ""

    def test_published(self):
        self.assertEqual(self.run_case("published"), (0, "release_needed=false"))

    def test_absent(self):
        self.assertEqual(self.run_case("absent"), (0, "release_needed=true"))

    def test_unknown_state_fails_closed(self):
        for scenario in ("repo-inaccessible", "unauthorized", "forbidden", "rate-limit",
                         "server", "timeout", "ambiguous"):
            with self.subTest(scenario=scenario):
                self.assertEqual(self.run_case(scenario), (1, ""))

    def test_explicit_tag_and_manual_dispatch(self):
        self.assertEqual(self.run_case("timeout", ref="tag"), (0, "release_needed=true"))
        self.assertEqual(self.run_case("timeout", event="workflow_dispatch"),
                         (0, "release_needed=true"))

if __name__ == "__main__":
    unittest.main(verbosity=2)
