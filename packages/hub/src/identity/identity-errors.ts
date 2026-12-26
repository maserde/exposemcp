export const identityErrors = {
  /** The required Hub identity key is missing. */
  missingHubKey: (file: string): Error =>
    new Error(
      `The key of the Hub is missing (${file}). Restore it from a backup. Or run "docker compose run --rm hub hub identity create", and then pair every Relay again.`,
    ),
};
