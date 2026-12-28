import React, { useCallback, useEffect, useState } from 'react';
import { BackHandler, StyleSheet, View } from 'react-native';
import { RouteProp, useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Habit, HabitTimer, RootStackNavigation, RootStackParamList } from '../types/types';
import Button from '../components/Button';
import PassphrasePopup from '../components/PassphrasePopup';
import ProgressRing from '../components/ProgressRing';
import { ThemedText } from '../components/ThemedText';
import { useTheme } from '../context/ThemeContext';
import { FINISH_EARLY_MESSAGES } from '../constants/strings';
import { getHabitTimer, getHabits, setHabitTimer } from '../storage';
import { gutter, spacing } from '../theme';
import { haptics } from '../utils/haptics';
import { logger } from '../utils/logger';
import { setHabitDone } from '../utils/planService';

const clock = (ms: number) => {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const two = (n: number) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${two(m)}:${two(s)}`;
};

/**
 * A habit's timer: start it, wait for it to run out, and the habit is done.
 * Finishing early counts too, but costs a typed phrase.
 */
const HabitTimerScreen: React.FC = () => {
    const navigation = useNavigation<RootStackNavigation>();
    const { params } = useRoute<RouteProp<RootStackParamList, 'HabitTimer'>>();
    const { colors } = useTheme().theme;
    const insets = useSafeAreaInsets();
    const [habit, setHabit] = useState<Habit | null>(null);
    const [timer, setTimer] = useState<HabitTimer | null>(null);
    const [now, setNow] = useState(Date.now());
    const [confirming, setConfirming] = useState(false);
    const [finished, setFinished] = useState(false);

    const leave = useCallback(() => {
        navigation.navigate('BottomTabs', { screen: 'Habits', params: { view: 'today' } }, { pop: true });
    }, [navigation]);

    // Load the habit and the running timer; start one if this habit has none.
    useEffect(() => {
        (async () => {
            const [habits, saved] = await Promise.all([getHabits(), getHabitTimer()]);
            const found = habits.find(h => h.id === params.habitId);
            if (!found) {
                await setHabitTimer(null);
                leave();
                return;
            }
            let active = saved && saved.habitId === found.id && saved.date === params.date ? saved : null;
            if (!active) {
                const at = Date.now();
                active = { habitId: found.id, date: params.date, startedAt: at, endsAt: at + found.duration * 60_000 };
                await setHabitTimer(active);
            }
            setHabit(found);
            setTimer(active);
        })().catch(error => {
            logger.warn('Could not open the timer', error);
            leave();
        });
    }, [leave, params.date, params.habitId]);

    const complete = useCallback(async () => {
        if (!habit) {
            return;
        }
        setFinished(true);
        haptics.success();
        await setHabitDone(habit.id, params.date, true);
        await setHabitTimer(null);
    }, [habit, params.date]);

    useEffect(() => {
        if (!timer || finished) {
            return;
        }
        const id = setInterval(() => setNow(Date.now()), 500);
        return () => clearInterval(id);
    }, [timer, finished]);

    useEffect(() => {
        if (timer && !finished && now >= timer.endsAt) {
            complete();
        }
    }, [now, timer, finished, complete]);

    // Only the buttons leave this screen.
    useFocusEffect(
        useCallback(() => {
            const sub = BackHandler.addEventListener('hardwareBackPress', () => true);
            return () => sub.remove();
        }, []),
    );

    if (!habit || !timer) {
        return <View style={[styles.screen, { backgroundColor: colors.background }]} />;
    }

    const total = timer.endsAt - timer.startedAt;
    const left = timer.endsAt - now;

    return (
        <View style={[styles.screen, { backgroundColor: colors.background, paddingTop: insets.top, paddingBottom: insets.bottom }]}>
            <View style={styles.content}>
                <ThemedText size="large" weight="bold" style={styles.title}>
                    {habit.title}
                </ThemedText>
                <ProgressRing size={260} strokeWidth={10} progress={finished ? 1 : 1 - left / total} color={colors.accent}>
                    <View style={styles.center}>
                        <ThemedText size="xlarge" weight="bold" tabular>
                            {finished ? 'Done' : clock(left)}
                        </ThemedText>
                    </View>
                </ProgressRing>
                {finished && (
                    <ThemedText color="muted" style={styles.title}>
                        {habit.title} is checked off. Well done.
                    </ThemedText>
                )}
            </View>
            <View style={styles.buttons}>
                {finished ? (
                    <Button label="Done" onPress={leave} />
                ) : (
                    <Button label="Finish early" variant="secondary" onPress={() => setConfirming(true)} />
                )}
            </View>
            <PassphrasePopup
                visible={confirming}
                phrases={FINISH_EARLY_MESSAGES}
                message="Finishing early still counts. Type the text below to confirm."
                onClose={() => setConfirming(false)}
                onConfirm={async () => {
                    setConfirming(false);
                    await complete();
                }}
            />
        </View>
    );
};

const styles = StyleSheet.create({
    screen: {
        flex: 1,
    },
    content: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: gutter,
    },
    title: {
        textAlign: 'center',
        marginBottom: spacing.xl,
    },
    center: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
    },
    buttons: {
        paddingHorizontal: gutter,
        paddingBottom: spacing.lg,
    },
});

export default HabitTimerScreen;
