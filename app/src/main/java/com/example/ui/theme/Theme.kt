package com.example.ui.theme

import android.os.Build
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalContext

private val DarkColorScheme = darkColorScheme(
    primary = ClassroomPrimaryDark,
    onPrimary = ClassroomOnPrimaryDark,
    primaryContainer = ClassroomPrimaryContainerDark,
    onPrimaryContainer = ClassroomOnPrimaryContainerDark,
    secondary = ClassroomSecondaryDark,
    onSecondary = ClassroomOnSecondaryDark,
    secondaryContainer = ClassroomSecondaryContainerDark,
    onSecondaryContainer = ClassroomOnSecondaryContainerDark,
    tertiary = ClassroomTertiaryDark,
    onTertiary = ClassroomOnTertiaryDark,
    tertiaryContainer = ClassroomTertiaryContainerDark,
    onTertiaryContainer = ClassroomOnTertiaryContainerDark,
    background = ClassroomBackgroundDark,
    onBackground = ClassroomOnBackgroundDark,
    surface = ClassroomSurfaceDark,
    onSurface = ClassroomOnSurfaceDark,
    surfaceVariant = ClassroomSurfaceVariantDark,
    onSurfaceVariant = ClassroomOnSurfaceVariantDark,
    outline = ClassroomOutline,
    outlineVariant = ClassroomOutlineVariant
)

private val LightColorScheme = lightColorScheme(
    primary = ClassroomPrimary,
    onPrimary = ClassroomOnPrimary,
    primaryContainer = ClassroomPrimaryContainer,
    onPrimaryContainer = ClassroomOnPrimaryContainer,
    secondary = ClassroomSecondary,
    onSecondary = ClassroomOnSecondary,
    secondaryContainer = ClassroomSecondaryContainer,
    onSecondaryContainer = ClassroomOnSecondaryContainer,
    tertiary = ClassroomTertiary,
    onTertiary = ClassroomOnTertiary,
    tertiaryContainer = ClassroomTertiaryContainer,
    onTertiaryContainer = ClassroomOnTertiaryContainer,
    background = ClassroomBackground,
    onBackground = ClassroomOnBackground,
    surface = ClassroomSurface,
    onSurface = ClassroomOnSurface,
    surfaceVariant = ClassroomSurfaceVariant,
    onSurfaceVariant = ClassroomOnSurfaceVariant,
    outline = ClassroomOutline,
    outlineVariant = ClassroomOutlineVariant
)

@Composable
fun MyApplicationTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    dynamicColor: Boolean = false, // Keep Google Classroom branded look consistent
    content: @Composable () -> Unit
) {
    val colorScheme = when {
        dynamicColor && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S -> {
            val context = LocalContext.current
            if (darkTheme) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context)
        }
        darkTheme -> DarkColorScheme
        else -> LightColorScheme
    }

    MaterialTheme(
        colorScheme = colorScheme,
        typography = AppTypography,
        content = content
    )
}
