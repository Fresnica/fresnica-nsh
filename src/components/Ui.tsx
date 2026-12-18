import { Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import type { JSX } from "nsh/types";
import { palette } from "../state/wallet";

export function Card(props: { children: JSX.Element; gap?: number }) {
  return (
    <View
      style={{
        backgroundColor: palette().surface,
        borderColor: palette().border,
        borderWidth: 1,
        borderRadius: 12,
        padding: 14,
        gap: props.gap ?? 10,
      }}
    >
      {props.children}
    </View>
  );
}

export function SectionTitle(props: { title: string; subtitle?: string }) {
  return (
    <View style={{ gap: 2 }}>
      <Text style={{ fontSize: 16, fontWeight: "700", color: palette().contentPrimary }}>
        {props.title}
      </Text>
      <If when={props.subtitle}>
        {(sub) => (
          <Text style={{ fontSize: 12, color: palette().contentSecondary }}>{sub()}</Text>
        )}
      </If>
    </View>
  );
}

export function PrimaryButton(props: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <Button
      disabled={props.disabled}
      onPress={props.onPress}
      style={{
        backgroundColor: props.disabled ? palette().border : palette().primary,
        borderRadius: 10,
        paddingVertical: 10,
        paddingHorizontal: 14,
        alignItems: "center",
      }}
    >
      <Text style={{ color: palette().onPrimary, fontWeight: "600", fontSize: 14 }}>
        {props.label}
      </Text>
    </Button>
  );
}

export function SecondaryButton(props: {
  label: string;
  onPress: () => void;
  danger?: boolean;
}) {
  return (
    <Button
      onPress={props.onPress}
      style={{
        backgroundColor: props.danger ? palette().negative : palette().surfaceRaised,
        borderColor: props.danger ? palette().negative : palette().border,
        borderWidth: 1,
        borderRadius: 10,
        paddingVertical: 8,
        paddingHorizontal: 12,
        alignItems: "center",
      }}
    >
      <Text
        style={{
          color: props.danger ? palette().onDanger : palette().contentPrimary,
          fontWeight: "600",
          fontSize: 13,
        }}
      >
        {props.label}
      </Text>
    </Button>
  );
}

export function FieldInput(props: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  masked?: boolean;
}) {
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ fontSize: 12, fontWeight: "600", color: palette().contentSecondary }}>
        {props.label}
      </Text>
      <Input
        accessibilityLabel={props.label}
        placeholder={props.placeholder}
        value={props.value}
        masked={props.masked}
        onChange={(e) => props.onChange(e.value)}
        style={{
          borderColor: palette().border,
          borderWidth: 1,
          borderRadius: 8,
          paddingVertical: 8,
          paddingHorizontal: 10,
          color: palette().contentPrimary,
          backgroundColor: palette().background,
          fontSize: 14,
        }}
      />
    </View>
  );
}
