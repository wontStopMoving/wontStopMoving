import type {NextConfig} from 'next';
import { CONTENT_SIGNAL, HOME_DISCOVERY_LINKS } from './src/lib/agent-discovery';

// Next.js hydration uses inline scripts on cached pages. The production
// script policy limits external scripts and disallows eval without a nonce.
// Cloudflare injects its Web Analytics beacon from static.cloudflareinsights.com.
const scriptSource = "script-src 'self' 'unsafe-inline' https://www.googletagmanager.com https://apis.google.com https://www.google.com https://www.gstatic.com https://static.cloudflareinsights.com";
// Every form posts to its own page (see the form rule in eslint.config.mjs).
const enforcedPolicy = ["frame-ancestors 'none'", "object-src 'none'", "base-uri 'self'", "form-action 'self'"];
if (process.env.NODE_ENV === 'production') enforcedPolicy.push(scriptSource);

// Evaluate tighter asset and connection rules before enforcing them.
const candidatePolicy = [
  "default-src 'self'",
  scriptSource,
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  "connect-src 'self' https://www.google.com/recaptcha/ https://*.googleapis.com https://*.firebaseio.com wss://*.firebaseio.com https://*.google-analytics.com https://www.googletagmanager.com https://cloudflareinsights.com",
  "frame-src 'self' https://*.firebaseapp.com https://www.google.com https://recaptcha.google.com",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'self'",
].join('; ');

const securityHeaders = [
  { key: 'Content-Security-Policy-Report-Only', value: candidatePolicy },
  { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(self), payment=(self)' },
  { key: 'Content-Security-Policy', value: enforcedPolicy.join('; ') },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [
      { source: '/:path*', headers: securityHeaders },
      { source: '/', headers: [
        { key: 'Link', value: HOME_DISCOVERY_LINKS },
        { key: 'Content-Signal', value: CONTENT_SIGNAL },
      ] },
      { source: '/.well-known/:catalog(ard|ai-catalog).json', headers: [
        { key: 'Access-Control-Allow-Origin', value: '*' },
        { key: 'Content-Signal', value: CONTENT_SIGNAL },
      ] },
    ];
  },
  async redirects() {
    return [
      { source: '/security.txt', destination: '/.well-known/security.txt', permanent: true },
    ];
  },
  // `npm run dev:local` only: send the browser's Firebase emulator traffic through
  // this server, so the whole app runs on one origin (some browsers and embedded
  // panes block a page from calling other localhost ports).
  async rewrites() {
    const discovery = [{ source: '/.well-known/ai-catalog.json', destination: '/.well-known/ard.json' }];
    if (process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATORS !== 'true') return discovery;
    return [
      ...discovery,
      { source: '/identitytoolkit.googleapis.com/:path*', destination: 'http://127.0.0.1:9199/identitytoolkit.googleapis.com/:path*' },
      { source: '/securetoken.googleapis.com/:path*', destination: 'http://127.0.0.1:9199/securetoken.googleapis.com/:path*' },
      { source: '/emulator/:path*', destination: 'http://127.0.0.1:9199/emulator/:path*' },
      { source: '/google.firestore.v1.Firestore/:path*', destination: 'http://127.0.0.1:8180/google.firestore.v1.Firestore/:path*' },
    ];
  },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'placehold.co',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'images.unsplash.com',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'picsum.photos',
        port: '',
        pathname: '/**',
      },
    ],
  },
};

export default nextConfig;
