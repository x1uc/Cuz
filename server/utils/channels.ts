import { channelManager } from '../../channels/registry'
import type { SendChannelMessageInput } from '../../channels/types'
import type { ChannelsOverview, SendChannelMessageResult } from '../../shared/channels'

export function getChannelManager() {
  return channelManager
}

export function getChannelsOverview(): Promise<ChannelsOverview> {
  return channelManager.overview()
}

export async function listConnectedChannels(): Promise<string[]> {
  const { channels } = await channelManager.overview()
  return channels
    .filter(channel => channel.status.state === 'connected' && channel.meta.capabilities.outbound)
    .map(channel => channel.meta.id)
}

export function sendChannelMessage(input: SendChannelMessageInput): Promise<SendChannelMessageResult> {
  return channelManager.send(input)
}
