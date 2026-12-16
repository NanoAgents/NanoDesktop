export function isLinux(platform: string | undefined = typeof navigator !== 'undefined' ? navigator.platform : undefined): boolean {
  return typeof platform === 'string' && platform.startsWith('Linux');
}
