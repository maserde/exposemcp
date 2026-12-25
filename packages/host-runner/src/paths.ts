/** Only root can change this folder. The service and the approvals run from here, never from the npm folder (BE-33). */
export const BASE_DIR = '/opt/mcp-platform';
export const PROGRAM = `${BASE_DIR}/bin/relay-host`;

export function runnerPaths(base = BASE_DIR) {
  return {
    base,
    /** The command for the owner. */
    program: `${base}/bin/relay-host`,
    code: `${base}/bin/relay-host.mjs`,
    node: `${base}/node`,
    data: `${base}/data`,
    pairing: `${base}/data/runner.json`,
    approvals: `${base}/data/approvals.json`,
    requests: `${base}/data/requests.json`,
    logs: `${base}/data/logs`,
    /** The home folders of MCPs that run as the separate user. */
    homes: `${base}/homes`,
  };
}
export type RunnerPaths = ReturnType<typeof runnerPaths>;
