import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useTheme } from '../context/ThemeContext';
import { spacing } from '../theme';
import Dialog from './Dialog';
import Icon, { IconName } from './Icon';
import { ThemedText } from './ThemedText';

export interface ChecklistItem<T extends string> {
    key: T;
    label: string;
    detail?: string;
}

interface Props<T extends string> {
    visible: boolean;
    title: string;
    message?: string;
    icon?: IconName;
    items: ChecklistItem<T>[];
    /** Ticked when it opens; everything if left out. */
    initial?: T[];
    confirmLabel: string;
    onConfirm: (keys: T[]) => void | Promise<unknown>;
    onClose: () => void;
}

/** Pick some or all of a few things: "Everything" on top, then one row each. */
function ChecklistDialog<T extends string>({ visible, title, message, icon, items, initial, confirmLabel, onConfirm, onClose }: Props<T>) {
    const { colors } = useTheme().theme;
    const { height } = useWindowDimensions();
    const [picked, setPicked] = useState<T[]>([]);
    useEffect(() => {
        if (visible) {
            setPicked(initial ?? items.map(i => i.key));
        }
        // Only when it opens: a refresh behind it must not undo what was ticked.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [visible]);

    const chosen = items.map(i => i.key).filter(k => picked.includes(k));
    const all = chosen.length === items.length;

    const row = (key: string, label: string, detail: string | undefined, checked: boolean, onPress: () => void, strong = false) => {
        const box = checked ? { borderColor: colors.accent, backgroundColor: colors.accent } : { borderColor: colors.border };
        return (
        <Pressable
            key={key}
            onPress={onPress}
            accessibilityRole="checkbox"
            accessibilityLabel={label}
            accessibilityState={{ checked }}
            style={({ pressed }) => [styles.row, { borderBottomColor: colors.border, opacity: pressed ? 0.7 : 1 }]}>
            <View style={[styles.box, box]}>
                {checked && <Icon name="Check" size={14} tint={colors.onAccent} strokeWidth={2.8} />}
            </View>
            <ThemedText weight={strong ? 'bold' : 'medium'} style={styles.label}>
                {label}
            </ThemedText>
            {!!detail && (
                <ThemedText size="small" color="muted" tabular>
                    {detail}
                </ThemedText>
            )}
        </Pressable>
        );
    };

    return (
        <Dialog
            visible={visible}
            onClose={onClose}
            title={title}
            message={message}
            icon={icon}
            actions={[
                { label: 'Cancel', onPress: onClose, variant: 'secondary' },
                { label: confirmLabel, onPress: () => onConfirm(chosen), disabled: chosen.length === 0 },
            ]}>
            <ScrollView style={[styles.list, { maxHeight: height * 0.5 }]}>
                {items.length > 1 && row('*', 'Everything', undefined, all, () => setPicked(all ? [] : items.map(i => i.key)), true)}
                {items.map(i =>
                    row(i.key, i.label, i.detail, picked.includes(i.key), () =>
                        setPicked(p => (p.includes(i.key) ? p.filter(k => k !== i.key) : [...p, i.key])),
                    ),
                )}
            </ScrollView>
        </Dialog>
    );
}

const styles = StyleSheet.create({
    list: {
        marginTop: spacing.md,
    },
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        minHeight: 46,
        borderBottomWidth: StyleSheet.hairlineWidth,
    },
    box: {
        width: 22,
        height: 22,
        borderRadius: 6,
        borderWidth: 1.5,
        alignItems: 'center',
        justifyContent: 'center',
        marginRight: spacing.md,
    },
    label: {
        flex: 1,
        marginRight: spacing.sm,
    },
});

export default ChecklistDialog;
