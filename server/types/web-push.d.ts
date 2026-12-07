declare module 'web-push' {
  export interface RequestDetails {
    endpoint: string;
    method: string;
    headers: Record<string, string | number>;
    body: Buffer | null;
  }

  export interface VapidDetails {
    subject: string;
    publicKey: string;
    privateKey: string;
  }

  export function generateRequestDetails(
    subscription: {
      endpoint: string;
      keys: { p256dh: string; auth: string };
    },
    payload: string | Buffer,
    options: { vapidDetails: VapidDetails; TTL: number; urgency: 'normal'; contentEncoding: 'aes128gcm' },
  ): RequestDetails;
}
