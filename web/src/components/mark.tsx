/** The review queue mark, shared with the browser favicon. */
interface MarkProps {
  size?: number;
  className?: string;
}

export function Mark({ size = 28, className }: MarkProps) {
  return (
    <img
      src="/favicon.svg"
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      draggable={false}
      className={className}
    />
  );
}
