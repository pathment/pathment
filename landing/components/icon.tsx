import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import {
  ArrowRight02Icon,
  ArrowUpRight01Icon,
  Audit01Icon,
  Cancel01Icon,
  Certificate01Icon,
  ChevronDownIcon,
  FileAddIcon,
  Menu01Icon,
  Message01Icon,
  Mortarboard01Icon,
  Task01Icon,
  Tick02Icon,
  UserGroupIcon,
  UsersIcon,
} from "@hugeicons/core-free-icons";

const icons = {
  arrow: ArrowRight02Icon,
  external: ArrowUpRight01Icon,
  close: Cancel01Icon,
  chevron: ChevronDownIcon,
  menu: Menu01Icon,
  check: Tick02Icon,
  users: UsersIcon,
  learn: Mortarboard01Icon,
  message: Message01Icon,
  task: Task01Icon,
  certificate: Certificate01Icon,
  apply: FileAddIcon,
  place: UserGroupIcon,
  review: Audit01Icon,
  certify: Certificate01Icon,
} satisfies Record<string, IconSvgElement>;

export function Icon({
  name,
  size = 16,
  className,
}: {
  name: keyof typeof icons;
  size?: number;
  className?: string;
}) {
  return (
    <HugeiconsIcon
      icon={icons[name]}
      size={size}
      strokeWidth={1.5}
      color="currentColor"
      className={className}
    />
  );
}
