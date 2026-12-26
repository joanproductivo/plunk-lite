'use client';

import * as React from 'react';
import * as RechartsPrimitive from 'recharts';

import {cn} from '../../lib';

// ============================================
// TYPES
// ============================================

export type ChartConfig = Record<
  string,
  {
    label?: React.ReactNode;
    icon?: React.ComponentType;
    color?: string;
    theme?: {
      light?: string;
      dark?: string;
    };
  }
>;

// ============================================
// CHART CONTAINER
// ============================================

interface ChartContainerProps extends React.ComponentProps<'div'> {
  config: ChartConfig;
  children: React.ComponentProps<typeof RechartsPrimitive.ResponsiveContainer>['children'];
}

function ChartContainer({id, className, children, config, ref, ...props}: ChartContainerProps) {
    const uniqueId = React.useId();
    const chartId = `chart-${id || uniqueId.replace(/:/g, '')}`;

    return (
      <div
        data-chart={chartId}
        ref={ref}
        className={cn('flex aspect-video justify-center text-xs', className)}
        {...props}
      >
        <ChartStyle id={chartId} config={config} />
        <RechartsPrimitive.ResponsiveContainer>{children}</RechartsPrimitive.ResponsiveContainer>
      </div>
    );
}
ChartContainer.displayName = 'ChartContainer';

// ============================================
// CHART STYLE
// ============================================

const ChartStyle = ({id, config}: {id: string; config: ChartConfig}) => {
  const colorConfig = Object.entries(config).filter(([_, config]) => config.theme || config.color);

  if (!colorConfig.length) {
    return null;
  }

  return (
    <style
      dangerouslySetInnerHTML={{
        __html: `[data-chart="${id}"] {
${Object.entries(config)
  .filter(([_, config]) => config.theme || config.color)
  .map(([key, itemConfig]) => {
    const color = typeof itemConfig.color === 'string' ? itemConfig.color : itemConfig.color;
    return color ? `  --color-${key}: ${color};` : null;
  })
  .filter(Boolean)
  .join('\n')}
}`,
      }}
    />
  );
};

// ============================================
// CHART TOOLTIP
// ============================================

const ChartTooltip = RechartsPrimitive.Tooltip;

// ============================================
// CHART LEGEND
// ============================================

const ChartLegend = RechartsPrimitive.Legend;

export {ChartContainer, ChartTooltip, ChartLegend, ChartStyle};
