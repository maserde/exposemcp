export const MAX_PROVIDER_CAUSE_DEPTH = 4;

export const SENSITIVE_PROVIDER_TEXT =
  /https?:\/\/[^\s<>"']+|\bsk_(?:test|live)_[\w-]+|[\p{L}\p{N}._%+!#$&'*=/^?`{|}~-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/giu;
