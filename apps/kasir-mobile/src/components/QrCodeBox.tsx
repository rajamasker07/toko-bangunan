import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import { generateQrMatrix, qrMatrixToSvgPath } from '../utils/qrMatrix';

interface QrCodeBoxProps {
  value: string;
  size?: number;
}

export const QrCodeBox: React.FC<QrCodeBoxProps> = ({ value, size = 104 }) => {
  const { path, viewBoxSize } = useMemo(() => {
    const matrix = generateQrMatrix(value);
    return qrMatrixToSvgPath(matrix, 4, 2);
  }, [value]);

  return (
    <View style={[styles.wrap, { width: size + 8, height: size + 8 }]}>
      <Svg width={size} height={size} viewBox={`0 0 ${viewBoxSize} ${viewBoxSize}`}>
        <Rect x={0} y={0} width={viewBoxSize} height={viewBoxSize} fill="#ffffff" />
        <Path d={path} fill="#0f172a" />
      </Svg>
    </View>
  );
};

const styles = StyleSheet.create({
  wrap: {
    backgroundColor: '#ffffff',
    padding: 4,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
