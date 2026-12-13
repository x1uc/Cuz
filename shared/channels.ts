export type ChannelAuthMode = 'qr' | 'credentials'

export interface ChannelCapabilities {
  inbound: boolean
  outbound: boolean
}

export interface ChannelMeta {
  id: string
  name: string
  description: string
  authMode: ChannelAuthMode
  capabilities: ChannelCapabilities
}

export type ChannelStatus =
  | { state: 'unbound' }
  | { state: 'binding'; qrImage?: string; needsPin?: boolean; detail?: string }
  | { state: 'connected'; accountLabel?: string }
  | { state: 'error'; message: string }

export interface ChannelSnapshot {
  meta: ChannelMeta
  status: ChannelStatus
}

export interface ChannelsOverview {
  defaultChannelId: string | null
  effectiveDefaultChannelId: string | null
  channels: ChannelSnapshot[]
}

export interface ChannelDeliveryResult {
  channelId: string
  ok: boolean
  clientId?: string
  imageError?: string
  error?: string
}

export interface SendChannelMessageResult {
  ok: boolean
  allSucceeded: boolean
  results: ChannelDeliveryResult[]
}
