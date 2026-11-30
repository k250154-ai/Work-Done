package com.example.ui.theme

import androidx.compose.ui.graphics.Color

// Flagship Dark Obsidian + Luminous Sage-Mint Palette (evolved from #9CB687)
val ObsidianBackground = Color(0xFF0B0E11)
val ObsidianSurface = Color(0xFF13181E)
val ObsidianSurfaceElevated = Color(0xFF1A212A)
val ObsidianSurfaceVariant = Color(0xFF212A35)
val ObsidianBorder = Color(0xFF2A3442)
val ObsidianBorderSubtle = Color(0xFF1E2630)

val TextPrimaryDark = Color(0xFFF0F4F8)
val TextSecondaryDark = Color(0xFF9AA8B8)
val TextMutedDark = Color(0xFF6B7888)

// Primary: Luminous Sage-Mint (dark-mode evolution of #9CB687)
val MintSagePrimary = Color(0xFF7CD49A)
val MintSageOnPrimary = Color(0xFF062914)
val MintSageContainer = Color(0xFF153823)
val MintSageOnContainer = Color(0xFFB7F5CB)

// Secondary: Crisp Electric Sky
val SkySecondary = Color(0xFF7EB6FF)
val SkyOnSecondary = Color(0xFF07254D)
val SkyContainer = Color(0xFF152E4F)
val SkyOnContainer = Color(0xFFD2E5FF)

// Tertiary: Warm Amber Glow
val AmberTertiary = Color(0xFFFFB469)
val AmberOnTertiary = Color(0xFF3E2000)
val AmberContainer = Color(0xFF3B240C)
val AmberOnContainer = Color(0xFFFFDDBE)

// Error / Missing: Soft Coral
val CoralError = Color(0xFFFF7B72)
val CoralOnError = Color(0xFF470C0A)
val CoralContainer = Color(0xFF3F1618)
val CoralOnContainer = Color(0xFFFFD2CE)

// Semantic Status Accents (Dark-Mode Tuned)
val StatusAssigned = Color(0xFF7EB6FF)
val StatusAssignedContainer = Color(0xFF152E4F)

val StatusTurnedIn = Color(0xFF7CD49A)
val StatusTurnedInContainer = Color(0xFF153823)

val StatusMissing = Color(0xFFFF7B72)
val StatusMissingContainer = Color(0xFF3F1618)

val StatusGraded = Color(0xFFC89EFF)
val StatusGradedContainer = Color(0xFF2B1945)

val StatusQueuedOffline = Color(0xFFFFB469)
val StatusQueuedContainer = Color(0xFF3B240C)

// Backward-compatible semantic aliases pointing to dark-mode friendly colors
val ClassroomPrimary = MintSagePrimary
val ClassroomSecondary = SkySecondary
val ClassroomTertiary = AmberTertiary

// Moody Course Card Banner Gradients
val BannerGradientMath = listOf(Color(0xFF133A27), Color(0xFF1E5F3E))
val BannerGradientScience = listOf(Color(0xFF132D58), Color(0xFF1E4D99))
val BannerGradientLiterature = listOf(Color(0xFF4D240B), Color(0xFF833F14))
val BannerGradientHistory = listOf(Color(0xFF31184F), Color(0xFF562B8A))
val BannerGradientArt = listOf(Color(0xFF4E161E), Color(0xFF862432))

// Fallback Light Palette (retained for system compatibility)
val ClassroomPrimaryLight = Color(0xFF137333)
val ClassroomBackgroundLight = Color(0xFFF6F8F6)
val ClassroomSurfaceLight = Color(0xFFFFFFFF)
