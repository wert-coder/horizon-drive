/**
 * Browser-side protocol helpers for the multiplayer client. Re-exports the
 * shared pure contracts and adds client encoding/decoding conveniences.
 */

import {
  PROTOCOL_VERSION,
  ROOM_CODE_LENGTH,
  parseServerMessage,
  type ClientMessage,
  type ServerMessage,
  type VehicleId,
} from '../shared/protocol';

export * from '../shared/protocol';

export function encodeClientMessage(message: ClientMessage): string {
  return JSON.stringify(message);
}

export function decodeServerMessage(raw: string): ServerMessage | null {
  return parseServerMessage(raw);
}

/** Uppercase alphanumeric room-code input for the join field. */
export function formatRoomCodeInput(value: string): string {
  return value
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, ROOM_CODE_LENGTH);
}

export function buildHelloMessage(input: {
  name: string;
  vehicle: VehicleId;
  paint: number;
  token?: string;
  room?: string;
  quick?: boolean;
}): ClientMessage {
  const hello: ClientMessage = {
    t: 'hello',
    v: PROTOCOL_VERSION,
    name: input.name,
    vehicle: input.vehicle,
    paint: input.paint,
  };
  if (input.token) hello.token = input.token;
  if (input.room) hello.room = input.room;
  if (input.quick) hello.quick = true;
  return hello;
}
