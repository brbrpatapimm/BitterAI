export type OAuthConnectionKind = "mcp" | "provider" | "custom";

export type OAuthConnectionStatus = "connected" | "needs_auth" | "expired" | "error";

export interface OAuthMetadata {
  resourceUrl: string;
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  revocationEndpoint?: string;
  scopesSupported?: string[];
  codeChallengeMethodsSupported?: string[];
  brandName?: string;
  brandIconUrl?: string;
}

export interface StoredOAuthConnection {
  id: string;
  name: string;
  kind: OAuthConnectionKind;
  resourceUrl: string;
  issuer?: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  revocationEndpoint?: string;
  clientId: string;
  clientSecret?: string;
  accessToken?: string;
  refreshToken?: string;
  tokenType?: string;
  scope?: string;
  expiresAt?: number;
  accountLabel?: string;
  brandIconUrl?: string;
  mcpServerId?: string;
  status: OAuthConnectionStatus;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PublicOAuthConnection {
  id: string;
  name: string;
  kind: OAuthConnectionKind;
  resourceUrl: string;
  issuer?: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  clientId: string;
  hasClientSecret: boolean;
  hasAccessToken: boolean;
  hasRefreshToken: boolean;
  scope?: string;
  expiresAt?: number;
  accountLabel?: string;
  brandIconUrl?: string;
  mcpServerId?: string;
  status: OAuthConnectionStatus;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PendingOAuthSession {
  state: string;
  connectionId: string;
  name: string;
  kind: OAuthConnectionKind;
  resourceUrl: string;
  issuer?: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  revocationEndpoint?: string;
  clientId: string;
  clientSecret?: string;
  codeVerifier: string;
  redirectUri: string;
  scope?: string;
  brandIconUrl?: string;
  mcpServerId?: string;
  createdAt: number;
}

export interface OAuthDiscoveryResult {
  ok: boolean;
  metadata?: OAuthMetadata;
  needsManualConfig?: boolean;
  error?: string;
}

export function toPublicOAuthConnection(conn: StoredOAuthConnection): PublicOAuthConnection {
  return {
    id: conn.id,
    name: conn.name,
    kind: conn.kind,
    resourceUrl: conn.resourceUrl,
    issuer: conn.issuer,
    authorizationEndpoint: conn.authorizationEndpoint,
    tokenEndpoint: conn.tokenEndpoint,
    clientId: conn.clientId,
    hasClientSecret: Boolean(conn.clientSecret),
    hasAccessToken: Boolean(conn.accessToken),
    hasRefreshToken: Boolean(conn.refreshToken),
    scope: conn.scope,
    expiresAt: conn.expiresAt,
    accountLabel: conn.accountLabel,
    brandIconUrl: conn.brandIconUrl,
    mcpServerId: conn.mcpServerId,
    status: conn.status,
    lastError: conn.lastError,
    createdAt: conn.createdAt,
    updatedAt: conn.updatedAt,
  };
}
