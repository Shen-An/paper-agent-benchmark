package org.paperagent.platform.web;

import jakarta.servlet.http.HttpServletRequest;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import org.paperagent.platform.domain.ApiError;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.MissingServletRequestParameterException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.web.ErrorResponse;
import org.springframework.web.multipart.MaxUploadSizeExceededException;
import org.springframework.web.servlet.resource.NoResourceFoundException;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;

@RestControllerAdvice
public class GlobalExceptionHandler {
    private static final Logger log = LoggerFactory.getLogger(GlobalExceptionHandler.class);
    @ExceptionHandler(ApiException.class)
    public ResponseEntity<Map<String, Object>> api(ApiException ex, HttpServletRequest request) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("status", ex.status());
        body.put("code", ex.code());
        body.put("title", ex.getMessage());
        body.put("detail", ex.getMessage());
        body.put("requestId", UUID.randomUUID().toString());
        if (ex.extensions() != null && !ex.extensions().isEmpty()) {
            body.putAll(ex.extensions());
        }
        return ResponseEntity.status(ex.status())
                .contentType(MediaType.APPLICATION_PROBLEM_JSON)
                .body(body);
    }

    @ExceptionHandler(DuplicateKeyException.class)
    public ResponseEntity<ApiError> duplicateKey(DuplicateKeyException ex, HttpServletRequest request) {
        return problem(HttpStatus.CONFLICT, "RESOURCE_CONFLICT", "资源已存在", "唯一约束冲突：相同标识的记录已存在");
    }

    @ExceptionHandler(HttpMessageNotReadableException.class)
    public ResponseEntity<ApiError> unreadableBody(HttpMessageNotReadableException ex, HttpServletRequest request) {
        return problem(HttpStatus.UNPROCESSABLE_ENTITY, "INVALID_REQUEST_BODY", "请求体无效", "请求体不是合法的 JSON 或字段格式无效");
    }

    @ExceptionHandler({MethodArgumentTypeMismatchException.class, MissingServletRequestParameterException.class})
    public ResponseEntity<ApiError> invalidRequest(Exception ex, HttpServletRequest request) {
        return problem(HttpStatus.UNPROCESSABLE_ENTITY, "INVALID_REQUEST", "请求参数无效", "请求参数缺失或类型不合法");
    }

    @ExceptionHandler(NoResourceFoundException.class)
    public ResponseEntity<ApiError> notFound(NoResourceFoundException ex, HttpServletRequest request) {
        return problem(HttpStatus.NOT_FOUND, "NOT_FOUND", "资源不存在", "请求路径不存在");
    }

    @ExceptionHandler(MaxUploadSizeExceededException.class)
    public ResponseEntity<ApiError> uploadTooLarge(MaxUploadSizeExceededException ex, HttpServletRequest request) {
        return problem(HttpStatus.PAYLOAD_TOO_LARGE, "PAYLOAD_TOO_LARGE", "上传文件过大", "上传内容超过平台允许的大小限制");
    }

    @ExceptionHandler(Exception.class)
    public ResponseEntity<ApiError> unexpected(Exception ex, HttpServletRequest request) {
        if (ex instanceof ErrorResponse er) {
            int rawStatus = er.getStatusCode().value();
            HttpStatus status = HttpStatus.resolve(rawStatus);
            if (status != null && status.is4xxClientError()) {
                log.warn("Handled HTTP error status {} [{}]: {}", rawStatus, ex.getClass().getSimpleName(), ex.getMessage());
                String code = status.name();
                return problem(status, code, status.getReasonPhrase(), "请求无法处理，请检查方法、请求头或参数");
            }
            log.warn("Handled HTTP error status {} [{}]: {}", rawStatus, ex.getClass().getSimpleName(), ex.getMessage());
        } else {
            log.error("Unhandled platform exception [{}]: {}", ex.getClass().getSimpleName(), ex.getMessage(), ex);
        }
        return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR)
                .contentType(MediaType.APPLICATION_PROBLEM_JSON)
                .body(new ApiError(500, "INTERNAL_ERROR", "内部错误", "服务暂时不可用", UUID.randomUUID().toString()));
    }

    private static ResponseEntity<ApiError> problem(HttpStatus status, String code, String title, String detail) {
        return ResponseEntity.status(status)
                .contentType(MediaType.APPLICATION_PROBLEM_JSON)
                .body(new ApiError(status.value(), code, title, detail, UUID.randomUUID().toString()));
    }
}
