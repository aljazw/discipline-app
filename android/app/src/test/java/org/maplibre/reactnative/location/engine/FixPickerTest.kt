package org.maplibre.reactnative.location.engine

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class FixPickerTest {
    private val picker = FixPicker()

    @Test fun `rough position shows until satellites come, then stays out`() {
        assertTrue(picker.accept(FixPicker.FUSED, 400f, 0))
        assertTrue(picker.accept(FixPicker.GPS, 12f, 1000))
        assertFalse(picker.accept(FixPicker.FUSED, 400f, 1500))
        assertFalse(picker.accept(FixPicker.FUSED, 8f, 1600))
        assertTrue(picker.accept(FixPicker.GPS, 14f, 2000))
    }

    @Test fun `fused takes over when satellites go quiet`() {
        assertTrue(picker.accept(FixPicker.GPS, 5f, 0))
        assertFalse(picker.accept(FixPicker.FUSED, 20f, 4000))
        assertTrue(picker.accept(FixPicker.FUSED, 20f, 6000))
        assertTrue(picker.accept(FixPicker.GPS, 6f, 7000))
    }

    @Test fun `poor satellites do not replace a good fused position`() {
        assertTrue(picker.accept(FixPicker.FUSED, 10f, 0))
        assertFalse(picker.accept(FixPicker.GPS, 80f, 1000))
        assertTrue(picker.accept(FixPicker.FUSED, 10f, 1100))
    }

    @Test fun `much better fused position beats poor satellites`() {
        assertTrue(picker.accept(FixPicker.GPS, 80f, 0))
        assertFalse(picker.accept(FixPicker.FUSED, 70f, 500))
        assertTrue(picker.accept(FixPicker.FUSED, 15f, 1000))
    }

    @Test fun `a worse fix from the same source still moves the dot, an older one does not`() {
        assertTrue(picker.accept(FixPicker.GPS, 5f, 1000))
        assertTrue(picker.accept(FixPicker.GPS, 30f, 2000))
        assertFalse(picker.accept(FixPicker.GPS, 3f, 1500))
    }

    @Test fun `network fills in when fused is silent, and does not blur a better fused position`() {
        assertTrue(picker.accept(FixPicker.NETWORK, 40f, 0))
        assertTrue(picker.accept(FixPicker.FUSED, 15f, 500))
        assertFalse(picker.accept(FixPicker.NETWORK, 40f, 1000))
        assertTrue(picker.accept(FixPicker.NETWORK, 40f, 6000))
        assertTrue(picker.accept(FixPicker.GPS, 10f, 6500))
        assertFalse(picker.accept(FixPicker.NETWORK, 9f, 7000))
    }
}
