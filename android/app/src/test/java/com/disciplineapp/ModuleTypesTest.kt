package com.disciplineapp

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * React Native lists every method of a native module when it loads, lambdas included. If one of
 * them mentions a type this Android doesn't have, the app crashes there, however well the call is
 * guarded (ApplicationExitInfo in MapModule crashed Android 10). Such code goes in its own class.
 */
class ModuleTypesTest {
    /** Types of Android itself that exist since Android 7 (API 24), the oldest supported. Check before adding one. */
    private val old = setOf(
        "android.app.Activity", "android.app.Notification", "android.app.PendingIntent", "android.content.Context",
        "android.content.Intent", "android.content.SharedPreferences", "android.content.pm.PackageManager",
        "android.content.pm.ApplicationInfo", "android.content.pm.ResolveInfo", "android.database.Cursor",
        "android.graphics.Bitmap", "android.graphics.drawable.Drawable", "android.location.Location", "android.net.Uri",
        "android.os.Bundle", "android.os.Handler", "android.os.IBinder", "android.view.View", "android.view.Window",
    )

    private fun modules(): List<Class<*>> {
        val root = File(MainActivity::class.java.protectionDomain.codeSource.location.toURI())
        val names = if (root.isDirectory) {
            root.walk().filter { it.name.endsWith("Module.class") }
                .map { it.relativeTo(root).path.removeSuffix(".class").replace(File.separatorChar, '.') }.toList()
        } else {
            java.util.zip.ZipFile(root).use { zip ->
                zip.entries().asSequence().map { it.name }.filter { it.endsWith("Module.class") && it.startsWith("com/disciplineapp/") }
                    .map { it.removeSuffix(".class").replace('/', '.') }.toList()
            }
        }
        return names.map { Class.forName(it, false, javaClass.classLoader) }
    }

    @Test fun `no native module mentions a type an older Android lacks`() {
        val found = modules()
        assertTrue("modules not found: ${found.size}", found.any { it.simpleName == "MapModule" } && found.size > 10)
        val unknown = found.flatMap { m ->
            m.declaredMethods.flatMap { it.parameterTypes.toList() + it.returnType }
                .map { it.name.trimStart('[').removePrefix("L").removeSuffix(";").substringBefore('$') }
                .filter { it.startsWith("android.") && it !in old }.map { "${m.simpleName}: $it" }
        }.distinct()
        assertEquals(emptyList<String>(), unknown)
    }
}
