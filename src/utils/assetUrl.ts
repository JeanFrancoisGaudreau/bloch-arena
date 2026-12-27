export const getAppBaseUrl = (): string => {
  if (typeof window === 'undefined') return '/';
  return new URL(import.meta.env.BASE_URL || './', window.location.href).href;
};

export const assetUrl = (path: string): string => {
  const clean = path.replace(/^\/+/, '');
  if (typeof window === 'undefined') return `/${clean}`;
  return new URL(clean, getAppBaseUrl()).href;
};
