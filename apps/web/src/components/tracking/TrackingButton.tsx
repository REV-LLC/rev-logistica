import type { ComponentPropsWithoutRef } from 'react';
import classes from './TrackingButton.module.css';

type TrackingButtonProps = ComponentPropsWithoutRef<'button'> & { iconOnly?: boolean };

export default function TrackingButton({ iconOnly = false, className, type = 'button', ...props }: TrackingButtonProps) {
  return <button {...props} type={type} className={[classes.button, iconOnly && classes.iconOnly, className].filter(Boolean).join(' ')} />;
}
