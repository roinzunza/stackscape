// Line icons for group tabs, as inline SVG paths.
const P: Record<string, string> = {
  cloudflare: 'M7 18h10.5a3.5 3.5 0 0 0 .4-6.98A5.5 5.5 0 0 0 7.4 9.6 4.2 4.2 0 0 0 7 18z',
  aws: 'M7 18h10.5a3.5 3.5 0 0 0 .4-6.98A5.5 5.5 0 0 0 7.4 9.6 4.2 4.2 0 0 0 7 18z',
  railway: 'M7 3v18M17 3v18M7 7h10M7 12h10M7 17h10',
  vercel: 'M12 4l9 16H3z',
  fly: 'M12 3a6 6 0 0 1 6 6c0 4-6 9-6 9s-6-5-6-9a6 6 0 0 1 6-6zM10 21h4',
  kubernetes: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 3.5V9M12 15v5.5M3.5 12H9M15 12h5.5',
  docker: 'M3 13h18c-.5 4-4 7-9 7s-8.5-3-9-7zM6 10h3v3H6zM9 10h3v3H9zM12 10h3v3h-3zM9 7h3v3H9z',
  clients: 'M3 5h12v9H3zM6 18h6M9 14v4M17 8h4v12h-4z',
  edge: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
  payments: 'M3 6h18v12H3zM3 10h18M7 15h4',
  auth: 'M6 11h12v9H6zM9 11V8a3 3 0 0 1 6 0v3M12 14v3',
  messaging: 'M3 6h18v12H3zM3 7l9 6 9-6',
  monitoring: 'M3 12h4l2-6 4 12 2-6h6',
  ai: 'M12 3l1.8 5.4L19 10l-5.2 1.6L12 17l-1.8-5.4L5 10l5.2-1.6zM18 16l.8 2.2L21 19l-2.2.8L18 22l-.8-2.2L15 19l2.2-.8z',
  data: 'M12 4c4 0 7 1.3 7 3s-3 3-7 3-7-1.3-7-3 3-3 7-3zM5 7v10c0 1.7 3 3 7 3s7-1.3 7-3V7M5 12c0 1.7 3 3 7 3s7-1.3 7-3',
  box: 'M4 7l8-4 8 4v10l-8 4-8-4zM4 7l8 4 8-4M12 11v10',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
};
P.gcp = P.azure = P.netlify = P.render = P.heroku = P.aws;
export function Glyph({ name, size = 14 }: { name: string; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={P[name] ?? P.box} /></svg>;
}
