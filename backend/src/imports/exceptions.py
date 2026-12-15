from src.exceptions import Conflict, DetailedHTTPException, NotFound


class ImportFileInvalid(DetailedHTTPException):
    """The file as a whole can't be imported (wrong format, header, size); rows are not read."""

    STATUS_CODE = 422
    DETAIL = "This file can't be imported"


class ImportFileTooLarge(DetailedHTTPException):
    STATUS_CODE = 413
    DETAIL = "The file is larger than 20 MB. Split it into smaller files."


class CatalogueChangedDuringImport(Conflict):
    DETAIL = (
        "Someone changed the catalogue while the import ran, so nothing was saved. "
        "Preview the file again, then import."
    )


class CatalogueChangedDuringPreview(Conflict):
    DETAIL = "Someone changed the catalogue while the preview ran. Preview the file again."


class ImportJobNotFound(NotFound):
    DETAIL = "This import has finished long ago or never existed. Upload the file again."


class ImportJobNotFinished(Conflict):
    DETAIL = "The import is still running. Download the rows with errors when it has finished."


class ImportJobFailed(Conflict):
    DETAIL = "This import failed before checking the rows, so it has no rows with errors."


class TooManyImports(DetailedHTTPException):
    STATUS_CODE = 429
    DETAIL = "You already have imports running. Wait for one to finish, then try again."
