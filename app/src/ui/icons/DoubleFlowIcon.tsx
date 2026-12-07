// Standard SOLO Virtus mobility icon ("Double Flow"), DESIGN_SYSTEM.md §6.
// Replaces every wheelchair/accessibility symbol. Geometry and stroke match Lucide icons.
export const DOUBLE_FLOW_PATH = 'M3 8 C6 2 9 2 12 8 S18 14 21 8 M3 16 C6 10 9 10 12 16 S18 22 21 16';

type Props = { size?: number; className?: string; label?: string };

export function DoubleFlowIcon({ size = 24, className, label }: Props) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
    >
      <path d={DOUBLE_FLOW_PATH} />
    </svg>
  );
}
