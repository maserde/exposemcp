export const serverErrors = {
  /** A management route has no valid action or owner-only declaration. */
  invalidManagementAction: (method: string, url: string): Error =>
    new Error(`Management route ${method} ${url} must declare a valid config.action or owner_only.`),
};
