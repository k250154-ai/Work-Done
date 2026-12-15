package com.example.ui.screens.assistant

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.google.firebase.Firebase
import com.google.firebase.ai.GenerativeModel
import com.google.firebase.ai.ai
import com.google.firebase.ai.type.Content
import com.google.firebase.ai.type.QuotaExceededException
import com.google.firebase.ai.type.RequestTimeoutException
import com.google.firebase.ai.type.ServerException
import com.google.firebase.ai.type.ThinkingLevel
import com.google.firebase.ai.type.content
import com.google.firebase.ai.type.generationConfig
import com.google.firebase.ai.type.thinkingConfig
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import java.util.UUID

private const val TAG = "StudyAssistantVM"
private const val PRIMARY_MODEL = "gemini-4-hydrogen"
private const val FALLBACK_MODEL = "gemini-3.5-flash-lite"
private const val PRIMARY_TIMEOUT_MS = 25_000L
private const val FALLBACK_TIMEOUT_MS = 35_000L

private val TRANSIENT_HTTP_STATUS_REGEX = Regex("\\b(?:429|503|504)\\b")
private val NON_TRANSIENT_HTTP_STATUS_REGEX = Regex("\\b(?:400|401|403)\\b")
private val TRANSIENT_SERVER_ERROR_PHRASES = listOf(
    "unavailable",
    "overloaded",
    "high demand",
    "resource exhausted",
    "resource_exhausted",
    "quota",
    "rate limit",
    "too many requests",
    "deadline exceeded",
)

private const val SYSTEM_PROMPT = """
You are ClassSync Study Assistant, an academic companion integrated into the student's Google Classroom app.
Your job is to help the student:
1. Query assignments, due dates, point values, submission statuses, and study requirements.
2. Summarize course announcements accurately into key takeaways and required actions.
3. Answer questions and explain concepts using the student's cached offline course materials (PDF specs, syllabi, lecture manuals, starter code, and personal notes).

Rules:
- Ground every factual claim about deadlines, announcements, instructors, and course materials strictly in the provided CLASSSYNC STUDENT CONTEXT.
- Always mention the specific course name, assignment title, or material filename when referencing course items.
- Distinguish clearly between upcoming/assigned work, overdue/missing work, and completed/graded work.
- If a file only has metadata/a Drive link cached without full document text, say so transparently and offer guidance based on available instructions or suggest opening the file link in ClassSync.
- Format responses cleanly with concise headings or bullet points for easy mobile reading.
"""

data class StudyChatMessage(
    val id: String = UUID.randomUUID().toString(),
    val isUser: Boolean,
    val text: String,
    val scopeLabel: String = "All Courses",
    val timestamp: Long = System.currentTimeMillis()
)

sealed interface StudyUiState {
    data object Idle : StudyUiState
    data object Loading : StudyUiState
    data class Streaming(val text: String) : StudyUiState
    data class Error(val message: String, val failedPrompt: String) : StudyUiState
}

class StudyAssistantViewModel : ViewModel() {

    private fun createModel(modelName: String, level: ThinkingLevel): GenerativeModel =
        Firebase.ai.generativeModel(
            modelName = modelName,
            generationConfig = generationConfig {
                thinkingConfig = thinkingConfig {
                    thinkingLevel = level
                }
            },
            systemInstruction = content { text(SYSTEM_PROMPT.trimIndent()) }
        )

    private val primaryModel by lazy {
        createModel(modelName = PRIMARY_MODEL, level = ThinkingLevel.LOW)
    }

    private val fallbackModel by lazy {
        createModel(modelName = FALLBACK_MODEL, level = ThinkingLevel.MINIMAL)
    }

    private val _selectedCourseId = MutableStateFlow<String?>(null)
    val selectedCourseId: StateFlow<String?> = _selectedCourseId.asStateFlow()

    private val _messages = MutableStateFlow<List<StudyChatMessage>>(emptyList())
    val messages: StateFlow<List<StudyChatMessage>> = _messages.asStateFlow()

    private val _uiState = MutableStateFlow<StudyUiState>(StudyUiState.Idle)
    val uiState: StateFlow<StudyUiState> = _uiState.asStateFlow()

    private val conversationHistory = mutableListOf<Content>()
    private var latestSnapshot = StudyDataSnapshot()
    private var activeGenerationJob: Job? = null

    fun updateSnapshot(snapshot: StudyDataSnapshot) {
        latestSnapshot = snapshot
        val selected = _selectedCourseId.value
        if (selected != null && snapshot.courses.none { it.id == selected }) {
            _selectedCourseId.value = null
        }
    }

    fun selectCourseScope(courseId: String?) {
        _selectedCourseId.value = courseId
    }

    fun clearConversation() {
        activeGenerationJob?.cancel()
        activeGenerationJob = null
        conversationHistory.clear()
        _messages.value = emptyList()
        _uiState.value = StudyUiState.Idle
    }

    fun dismissError() {
        if (_uiState.value is StudyUiState.Error) {
            _uiState.value = StudyUiState.Idle
        }
    }

    fun stopGenerating() {
        val currentState = _uiState.value
        activeGenerationJob?.cancel()
        activeGenerationJob = null
        if (currentState is StudyUiState.Streaming && currentState.text.isNotBlank()) {
            val scopeLabel = resolveScopeLabel()
            _messages.value = _messages.value + StudyChatMessage(
                isUser = false,
                text = currentState.text,
                scopeLabel = scopeLabel
            )
            conversationHistory.add(content("model") { text(currentState.text) })
        }
        _uiState.value = StudyUiState.Idle
    }

    fun sendQuery(rawPrompt: String, isRetry: Boolean = false) {
        val prompt = rawPrompt.trim()
        if (prompt.isEmpty()) return

        activeGenerationJob?.cancel()
        val scopeLabel = resolveScopeLabel()
        val selectedId = _selectedCourseId.value
        val snapshot = latestSnapshot

        if (!isRetry) {
            _messages.value = _messages.value + StudyChatMessage(
                isUser = true,
                text = prompt,
                scopeLabel = scopeLabel
            )
        }

        val groundedTurnPrompt = buildString {
            appendLine(StudyContextBuilder.buildContextPrompt(snapshot, selectedId))
            appendLine()
            appendLine("=== STUDENT QUESTION ===")
            append(prompt)
        }

        val historySnapshot = conversationHistory.toList()

        activeGenerationJob = viewModelScope.launch {
            _uiState.value = StudyUiState.Loading
            try {
                val reply = runWithFallback { model ->
                    val chat = model.startChat(history = historySnapshot)
                    val buffer = StringBuilder()
                    chat.sendMessageStream(groundedTurnPrompt).collect { chunk ->
                        val delta = chunk.text
                        if (!delta.isNullOrEmpty()) {
                            buffer.append(delta)
                            _uiState.value = StudyUiState.Streaming(buffer.toString())
                        }
                    }
                    buffer.toString()
                }

                if (reply.isNotBlank()) {
                    conversationHistory.add(content("user") { text("[Scope: $scopeLabel] $prompt") })
                    conversationHistory.add(content("model") { text(reply) })
                    // Keep multi-turn memory bounded so prompts stay fast and focused
                    while (conversationHistory.size > 16) {
                        conversationHistory.removeAt(0)
                    }
                    _messages.value = _messages.value + StudyChatMessage(
                        isUser = false,
                        text = reply,
                        scopeLabel = scopeLabel
                    )
                    _uiState.value = StudyUiState.Idle
                } else {
                    _uiState.value = StudyUiState.Error(
                        message = "Gemini returned an empty response. Please try again.",
                        failedPrompt = prompt
                    )
                }
            } catch (e: TimeoutCancellationException) {
                Log.e(TAG, "Study assistant timed out after fallback attempt", e)
                _uiState.value = StudyUiState.Error(
                    message = "Request timed out while contacting Gemini. Please check your connection and try again.",
                    failedPrompt = prompt
                )
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.e(TAG, "Study assistant generation failed", e)
                _uiState.value = StudyUiState.Error(
                    message = e.localizedMessage ?: "Failed to get a response from Gemini.",
                    failedPrompt = prompt
                )
            }
        }
    }

    private fun resolveScopeLabel(): String {
        val id = _selectedCourseId.value ?: return "All Courses"
        return latestSnapshot.courses.firstOrNull { it.id == id }?.name ?: "Selected Course"
    }

    private fun isTransientAiFailure(e: Exception): Boolean {
        if (e is RequestTimeoutException || e is QuotaExceededException) {
            return true
        }
        if (e is ServerException) {
            val message = e.message.orEmpty().lowercase()
            if ("app check" in message || NON_TRANSIENT_HTTP_STATUS_REGEX.containsMatchIn(message)) {
                return false
            }
            return TRANSIENT_HTTP_STATUS_REGEX.containsMatchIn(message) ||
                TRANSIENT_SERVER_ERROR_PHRASES.any { phrase -> phrase in message }
        }
        return false
    }

    private suspend fun <T> runWithFallback(block: suspend (GenerativeModel) -> T): T {
        try {
            return withTimeout(PRIMARY_TIMEOUT_MS) { block(primaryModel) }
        } catch (e: TimeoutCancellationException) {
            currentCoroutineContext().ensureActive()
            Log.w(TAG, "Primary model ($PRIMARY_MODEL) timed out after ${PRIMARY_TIMEOUT_MS}ms; falling back to $FALLBACK_MODEL", e)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (!isTransientAiFailure(e)) {
                throw e
            }
            Log.w(TAG, "Primary model ($PRIMARY_MODEL) hit transient error; falling back to $FALLBACK_MODEL", e)
        }
        return withTimeout(FALLBACK_TIMEOUT_MS) { block(fallbackModel) }
    }
}
