const COLORS = ['accent', 'success', 'warning', 'info', 'decoration-secondary', 'decoration-primary'] as const;

export const rowColor = (index: number): string => `var(--piui-${COLORS[index % COLORS.length]})`;
