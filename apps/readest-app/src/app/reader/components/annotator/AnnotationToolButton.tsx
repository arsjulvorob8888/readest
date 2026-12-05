import clsx from 'clsx';
import React, { useState } from 'react';

interface AnnotationToolButtonProps {
  showTooltip: boolean;
  tooltipText: string;
  disabled?: boolean;
  Icon: React.ElementType;
  /** Текст вместо значка — пункт «Мудрец» в меню выделения. */
  label?: string;
  onClick: () => void;
}

const AnnotationToolButton: React.FC<AnnotationToolButtonProps> = ({
  showTooltip,
  tooltipText,
  disabled,
  Icon,
  label,
  onClick,
}) => {
  const [buttonClicked, setButtonClicked] = useState(false);
  const handleClick = () => {
    setButtonClicked(true);
    onClick();
  };
  return (
    <div
      className={clsx('lg:tooltip lg:tooltip-bottom', label && 'shrink-0')}
      title={!buttonClicked && showTooltip ? tooltipText : undefined}
    >
      <button
        onClick={handleClick}
        aria-label={tooltipText}
        className={clsx(
          'flex h-8 min-h-8 items-center justify-center',
          label ? 'w-auto min-w-8 shrink-0 px-2' : 'w-8 p-0',
          disabled
            ? 'cursor-not-allowed opacity-50'
            : 'not-eink:hover:bg-base-200 eink:hover:border rounded-md',
        )}
        disabled={disabled}
      >
        {label ? (
          <span className='whitespace-nowrap text-xs font-semibold'>{label}</span>
        ) : (
          <Icon />
        )}
      </button>
    </div>
  );
};

export default AnnotationToolButton;
