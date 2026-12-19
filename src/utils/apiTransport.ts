const API_TRANSPORT_ERROR = -10000

const messages = {
  timeout: 'Request timed out',
  channel: 'Extension message channel unavailable',
  'no-response': 'Extension returned no response',
  network: 'Network request failed',
  http: 'HTTP request failed',
  'invalid-response': 'Invalid API response',
  internal: 'Extension request failed',
} as const

type FailureKind = keyof typeof messages

export interface ApiTransportFailure {
  code: typeof API_TRANSPORT_ERROR
  message: string
  transportError: {
    kind: FailureKind
    status?: number
  }
}

export function apiTransportFailure(kind: FailureKind, status?: number): ApiTransportFailure {
  return {
    code: API_TRANSPORT_ERROR,
    message: status === undefined
      ? messages[kind]
      : `HTTP ${status}`,
    transportError: { kind, status },
  }
}

export function isApiTransportFailure(value: unknown): value is ApiTransportFailure {
  const failure = value as ApiTransportFailure | null | undefined
  return failure?.code === API_TRANSPORT_ERROR && typeof failure.transportError?.kind === 'string'
}
