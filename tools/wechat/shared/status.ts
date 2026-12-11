export type WechatStatus =
  | { state: 'unbound' }
  | { state: 'binding'; qrImage?: string; needsPin: boolean }
  | { state: 'bound' }
  | { state: 'error'; message: string }
