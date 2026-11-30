package com.example.ui.theme

import androidx.compose.ui.graphics.Color

// White + #99D98C palette.
// ponytail: names kept from the old dark theme so screens didn't need touching;
// "Obsidian*" are now the light surfaces. Rename if the names start confusing people.
val Brand99D98C = Color(0xFF99D98C)

val ObsidianBackground = Color(0xFFFFFFFF)
val ObsidianSurface = Color(0xFFFFFFFF)
val ObsidianSurfaceElevated = Color(0xFFF4FAF2)
val ObsidianSurfaceVariant = Color(0xFFEAF5E7)
val ObsidianBorder = Color(0xFFD3E5CE)
val ObsidianBorderSubtle = Color(0xFFE6F0E3)

val TextPrimaryDark = Color(0xFF17251A)
val TextSecondaryDark = Color(0xFF55655A)
val TextMutedDark = Color(0xFF7A877E)

// Primary: deep green for text/icons on white (#99D98C itself is too light for text: ~1.6:1).
val MintSagePrimary = Color(0xFF2B6326)
val MintSageOnPrimary = Color(0xFFFFFFFF)
val MintSageContainer = Brand99D98C
val MintSageOnContainer = Color(0xFF15351A)

// Secondary: teal-blue from the same family
val SkySecondary = Color(0xFF1A759F)
val SkyOnSecondary = Color(0xFFFFFFFF)
val SkyContainer = Color(0xFFDCEFF7)
val SkyOnContainer = Color(0xFF0C3B52)

// Tertiary: amber for "due soon"
val AmberTertiary = Color(0xFFA15C00)
val AmberOnTertiary = Color(0xFFFFFFFF)
val AmberContainer = Color(0xFFFFEFD9)
val AmberOnContainer = Color(0xFF4A2A00)

// Error / Missing
val CoralError = Color(0xFFC62828)
val CoralOnError = Color(0xFFFFFFFF)
val CoralContainer = Color(0xFFFDE4E2)
val CoralOnContainer = Color(0xFF5C0F0B)

// Semantic status accents
val StatusAssigned = SkySecondary
val StatusAssignedContainer = SkyContainer

val StatusTurnedIn = MintSagePrimary
val StatusTurnedInContainer = Color(0xFFE3F5DE)

val StatusMissing = CoralError
val StatusMissingContainer = CoralContainer

val StatusGraded = Color(0xFF6A3FB5)
val StatusGradedContainer = Color(0xFFEEE6FA)

val StatusQueuedOffline = AmberTertiary
val StatusQueuedContainer = AmberContainer

val ClassroomPrimary = MintSagePrimary
val ClassroomSecondary = SkySecondary
val ClassroomTertiary = AmberTertiary

// Course banners: darker shades of the #99D98C family so white text stays readable.
val BannerGradientMath = listOf(Color(0xFF2B6326), Color(0xFF3F8A3A))
val BannerGradientScience = listOf(Color(0xFF184E77), Color(0xFF1A759F))
val BannerGradientLiterature = listOf(Color(0xFF14595C), Color(0xFF168AAD))
val BannerGradientHistory = listOf(Color(0xFF1E6091), Color(0xFF2B8A6E))
val BannerGradientArt = listOf(Color(0xFF2F5D3A), Color(0xFF34A0A4))

val ClassroomPrimaryLight = MintSagePrimary
val ClassroomBackgroundLight = ObsidianBackground
val ClassroomSurfaceLight = ObsidianSurface
