import { AccessToken, RoomServiceClient } from "livekit-server-sdk";

export interface LiveKitConfig {
  livekitUrl: string;
  livekitApiKey: string;
  livekitApiSecret: string;
}
export interface PreparedRoom {
  roomName: string;
  bridgeIdentity: string;
  agentIdentity: string;
  livekitUrl: string;
  participantToken: string;
}
export interface MediaRooms {
  create(input: { callId: string; expiresAt: number }): Promise<PreparedRoom>;
  delete(roomName: string): Promise<void>;
}

export function identities(callId: string) {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(callId))
    throw new Error("invalid_call_id");
  return {
    roomName: `tavus-${callId}`,
    bridgeIdentity: `chert-${callId}`,
    agentIdentity: `pal-${callId}`,
  };
}

export async function roomToken(
  config: LiveKitConfig,
  roomName: string,
  identity: string,
  expiresAt: number,
): Promise<string> {
  const ttl = Math.min(7199, Math.floor((expiresAt - Date.now()) / 1000));
  if (ttl <= 0) throw new Error("media_expired");
  const token = new AccessToken(config.livekitApiKey, config.livekitApiSecret, {
    identity,
    ttl,
  });
  token.addGrant({
    room: roomName,
    roomJoin: true,
    canPublish: true,
    canSubscribe: true,
    canPublishData: false,
  });
  return token.toJwt();
}

export class LiveKitRooms implements MediaRooms {
  private readonly client: RoomServiceClient;
  constructor(private readonly config: LiveKitConfig) {
    this.client = new RoomServiceClient(
      config.livekitUrl,
      config.livekitApiKey,
      config.livekitApiSecret,
      { requestTimeout: 4 },
    );
  }
  async create({
    callId,
    expiresAt,
  }: {
    callId: string;
    expiresAt: number;
  }): Promise<PreparedRoom> {
    const names = identities(callId);
    const participantToken = await roomToken(
      this.config,
      names.roomName,
      names.bridgeIdentity,
      expiresAt,
    );
    await this.client.createRoom({
      name: names.roomName,
      maxParticipants: 2,
      emptyTimeout: 30,
      departureTimeout: 5,
    });
    return { ...names, livekitUrl: this.config.livekitUrl, participantToken };
  }
  async delete(roomName: string): Promise<void> {
    try {
      await this.client.deleteRoom(roomName);
    } catch (error) {
      if (!(
        error &&
        typeof error === "object" &&
        "status" in error &&
        error.status === 404
      ))
        throw new Error("media_room_cleanup_failed");
    }
  }
}
