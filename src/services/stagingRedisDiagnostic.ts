export interface DiagnosticUser {
  getIdToken(): Promise<string>;
}

/** Obtain the current Firebase token only for this request; never return or store it. */
export async function invokeStagingRedisDiagnostic(
  user: DiagnosticUser | null,
  request: (idToken: string) => Promise<unknown>,
): Promise<unknown> {
  if (!user) throw new Error('Sign in to the staging app as a Super Admin first.');
  const idToken = await user.getIdToken();
  return request(idToken);
}
